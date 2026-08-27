import type { MergecordConfig, RoleCriterion, SponsorProvider, SpotlightNote } from "../config/schema.js";
import { fetchGitHubSponsors } from "../github/sponsors.js";
import type { GitHubClient } from "../github/client.js";
import type { OpenCollectiveClient } from "../opencollective/client.js";
import type { SponsorshipRecord, Store } from "../store/types.js";
import { logger } from "../util/logger.js";

/**
 * Provider-neutral sponsorship.
 *
 * GitHub Sponsors and Open Collective are reduced to the same internal
 * concept of a supporter, so that Discord recognition never depends on where
 * somebody chose to give.
 */

export interface SupporterStatus {
  /** Lowercased GitHub login, the key both providers can be matched on. */
  githubLogin: string;
  /**
   * Combined recurring monthly support across providers, in cents.
   *
   * Support is summed rather than taken as the highest single sponsorship:
   * splitting $100/month across two platforms should reach the same tier as
   * giving it all on one, otherwise the bot would quietly punish people for
   * using more than one funding platform.
   */
  monthlyAmountCents: number;
  providers: SponsorProvider[];
}

const log = logger.child({ component: "sponsors" });

/**
 * Collapses raw provider rows into one supporter per person.
 *
 * Rows without a GitHub login (anonymous backers, or Open Collective accounts
 * that have not published a GitHub profile) cannot be matched to a Discord
 * user and are therefore excluded here; they still count towards the public
 * sponsor total, which is computed from the store directly.
 */
export function aggregateSupporters(records: SponsorshipRecord[]): Map<string, SupporterStatus> {
  const supporters = new Map<string, SupporterStatus>();

  for (const record of records) {
    if (!record.active || !record.githubLogin) continue;

    const key = record.githubLogin.toLowerCase();
    const existing = supporters.get(key);

    if (existing) {
      existing.monthlyAmountCents += record.monthlyAmountCents;
      if (!existing.providers.includes(record.provider)) existing.providers.push(record.provider);
    } else {
      supporters.set(key, {
        githubLogin: key,
        monthlyAmountCents: record.monthlyAmountCents,
        providers: [record.provider],
      });
    }
  }

  return supporters;
}

/** Whether a supporter meets a sponsor role's providers and threshold. */
export function qualifiesForSponsorRole(
  status: SupporterStatus | undefined,
  criterion: Extract<RoleCriterion, { kind: "sponsor" }>,
): boolean {
  if (!status) return false;

  // The role may only accept sponsorship through particular providers.
  const viaAcceptedProvider = status.providers.some((provider) => criterion.providers.includes(provider));
  if (!viaAcceptedProvider) return false;

  return status.monthlyAmountCents >= criterion.minimumMonthlyCents;
}

/**
 * Pulls a fresh snapshot from every configured provider and replaces the
 * stored state. Because each provider is replaced wholesale, a sponsorship
 * that lapsed while a webhook was missed is corrected here.
 */
export async function syncSponsors(
  store: Store,
  github: GitHubClient,
  openCollective: OpenCollectiveClient | null,
): Promise<{ githubSponsors: number; openCollective: number }> {
  const counts = { githubSponsors: 0, openCollective: 0 };

  try {
    const sponsorships = await fetchGitHubSponsors(github);
    const records = sponsorships
      // One-time payments are real support but not a recurring sponsorship;
      // roles here track ongoing status.
      .filter((sponsorship) => !sponsorship.isOneTime)
      .map((sponsorship) => ({
        provider: "github_sponsors" as const,
        providerAccountId: sponsorship.accountId,
        githubLogin: sponsorship.login,
        handle: sponsorship.login,
        // GitHub Sponsors exposes no display name for a sponsor, only a login.
        displayName: null,
        // A private sponsorship grants roles like any other, but is only ever
        // reported as part of a count.
        isPublic: sponsorship.privacyLevel === "PUBLIC",
        monthlyAmountCents: sponsorship.monthlyAmountCents,
        active: true,
      }));

    await store.replaceSponsorships("github_sponsors", records);
    counts.githubSponsors = records.length;
  } catch (error) {
    // A provider outage must not wipe that provider's stored state, so the
    // replace is skipped entirely rather than applied with partial data.
    log.error("Could not sync GitHub Sponsors; leaving stored state untouched", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (openCollective) {
    try {
      const members = await openCollective.listMembers();
      const records = members
        .filter((member) => member.isActive)
        .map((member) => ({
          provider: "open_collective" as const,
          providerAccountId: member.accountId,
          githubLogin: member.githubLogin,
          handle: member.slug,
          displayName: member.name,
          isPublic: member.isPublic,
          monthlyAmountCents: member.monthlyAmountCents,
          active: true,
        }));

      await store.replaceSponsorships("open_collective", records);
      counts.openCollective = records.length;
    } catch (error) {
      log.error("Could not sync Open Collective; leaving stored state untouched", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  log.info("Sponsor sync complete", counts);
  return counts;
}

/** Current supporter state, keyed by lowercased GitHub login. */
export async function loadSupporters(store: Store): Promise<Map<string, SupporterStatus>> {
  return aggregateSupporters(await store.listActiveSponsorships());
}

/* -------------------------------------------------------------------------- */
/* The public view                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A sponsor as the community sees them, rather than as roles see them.
 *
 * `aggregateSupporters` above answers "which Discord member has earned what",
 * so it can only work with sponsorships carrying a GitHub login. This answers
 * "who is supporting this project", which is a wider question: an Open
 * Collective backer with no GitHub profile has a name and a public page even
 * though no Discord role can ever be derived from them.
 */
export interface PublicSponsor {
  /** Provider-native handles this sponsor is known by, lowercased. */
  handles: string[];
  /** The provider's display name, when one exists ("GitBook"). */
  displayName: string | null;
  githubLogin: string | null;
  /** Profile page, preferring GitHub when the sponsor has one. */
  url: string | null;
  providers: SponsorProvider[];
  monthlyAmountCents: number;
}

export interface SponsorSummary {
  /** Everyone currently supporting the project, named or not. */
  total: number;
  /** How many give through each platform. Someone on both is counted in both. */
  byProvider: { githubSponsors: number; openCollective: number };
  /** Sponsors who can be named, most support first. */
  named: PublicSponsor[];
  /**
   * Sponsors who cannot be named: private GitHub sponsorships and incognito
   * Open Collective contributions. Reported as a number so that the total
   * always adds up, rather than leaving people to wonder who is missing.
   */
  unnamed: number;
}

/**
 * One person may hold several sponsorships — one per platform, and one per
 * order on Open Collective. They are keyed exactly as `countActiveSponsors`
 * keys them, so the total here and the total in the store never disagree.
 */
function identityKey(record: SponsorshipRecord): string {
  return record.githubLogin
    ? record.githubLogin.toLowerCase()
    : `${record.provider}:${record.providerAccountId}`;
}

function profileUrl(record: SponsorshipRecord): string | null {
  if (record.githubLogin) return `https://github.com/${record.githubLogin}`;
  if (record.provider === "open_collective" && record.handle) {
    return `https://opencollective.com/${record.handle}`;
  }
  return null;
}

/** The whole public picture of who is supporting the project, in one pass. */
export function summarizeSponsors(records: SponsorshipRecord[]): SponsorSummary {
  const active = records.filter((record) => record.active);
  const identities = new Set<string>();
  const providers = { githubSponsors: new Set<string>(), openCollective: new Set<string>() };
  const named = new Map<string, PublicSponsor>();
  const unnamed = new Set<string>();

  for (const record of active) {
    const key = identityKey(record);
    identities.add(key);

    if (record.provider === "github_sponsors") providers.githubSponsors.add(key);
    else providers.openCollective.add(key);

    // Someone giving publicly on one platform and privately on the other is
    // named: they have already published that much themselves. The private
    // contribution is left out of their total, which stays theirs to disclose.
    if (!record.isPublic) {
      unnamed.add(key);
      continue;
    }

    const existing = named.get(key);
    if (!existing) {
      named.set(key, {
        handles: record.handle ? [record.handle.toLowerCase()] : [],
        displayName: record.displayName,
        githubLogin: record.githubLogin,
        url: profileUrl(record),
        providers: [record.provider],
        monthlyAmountCents: record.monthlyAmountCents,
      });
      continue;
    }

    existing.monthlyAmountCents += record.monthlyAmountCents;
    if (!existing.providers.includes(record.provider)) existing.providers.push(record.provider);
    if (record.handle && !existing.handles.includes(record.handle.toLowerCase())) {
      existing.handles.push(record.handle.toLowerCase());
    }
    // A name beats a handle, and a GitHub profile beats an Open Collective one.
    existing.displayName ??= record.displayName;
    if (!existing.githubLogin && record.githubLogin) {
      existing.githubLogin = record.githubLogin;
      existing.url = profileUrl(record);
    }
    existing.url ??= profileUrl(record);
  }

  for (const key of named.keys()) unnamed.delete(key);

  return {
    total: identities.size,
    byProvider: {
      githubSponsors: providers.githubSponsors.size,
      openCollective: providers.openCollective.size,
    },
    named: [...named.values()].sort(compareSponsors),
    unnamed: unnamed.size,
  };
}

/** Most support first; ties broken by name so the order never wobbles. */
function compareSponsors(a: PublicSponsor, b: PublicSponsor): number {
  if (a.monthlyAmountCents !== b.monthlyAmountCents) {
    return b.monthlyAmountCents - a.monthlyAmountCents;
  }
  return sponsorLabel(a).localeCompare(sponsorLabel(b), "en", { sensitivity: "base" });
}

/** How a sponsor is written: their own name if they have one, else a handle. */
export function sponsorLabel(sponsor: PublicSponsor): string {
  if (sponsor.displayName) return sponsor.displayName;
  if (sponsor.githubLogin) return `@${sponsor.githubLogin}`;
  return sponsor.handles[0] ?? "A supporter";
}

export interface SpotlightEntry {
  sponsor: PublicSponsor;
  /** The configured line about what they do with the project, when there is one. */
  note: string | null;
}

/**
 * The sponsors given their own line rather than a name in the list.
 *
 * Two ways in, because projects mean two different things by a spotlight: a
 * threshold ("everyone at $1,000/month or more"), and an editorial note about
 * a particular sponsor. A note wins over an amount — it is the more
 * deliberate signal, and it is how support that never touched either platform
 * gets credited.
 */
export function selectSpotlight(
  config: MergecordConfig,
  sponsors: PublicSponsor[],
): SpotlightEntry[] {
  const spotlight = config.sponsors.spotlight;
  if (!spotlight) return [];

  const entries: SpotlightEntry[] = [];

  for (const sponsor of sponsors) {
    const note = findNote(spotlight.notes, sponsor);
    const meetsThreshold =
      spotlight.minimumMonthlyCents !== null &&
      sponsor.monthlyAmountCents >= spotlight.minimumMonthlyCents;

    if (note === null && !meetsThreshold) continue;
    entries.push({ sponsor, note: note?.note ?? null });
  }

  // A note matching nobody active still renders: the spotlight is editorial,
  // and the support it credits — a large one-time gift, help that never
  // touched either platform — is exactly what no sync can see.
  for (const [key, note] of spotlight.notes) {
    if (sponsors.some((sponsor) => matchesKey(sponsor, key))) continue;
    entries.push({
      sponsor: {
        handles: [key],
        displayName: note.name ?? key,
        githubLogin: null,
        url: note.url,
        providers: [],
        monthlyAmountCents: 0,
      },
      note: note.note,
    });
  }

  return entries
    .sort((a, b) => {
      if ((a.note === null) !== (b.note === null)) return a.note === null ? 1 : -1;
      return compareSponsors(a.sponsor, b.sponsor);
    })
    .slice(0, spotlight.limit);
}

function findNote(notes: Map<string, SpotlightNote>, sponsor: PublicSponsor): SpotlightNote | null {
  if (sponsor.githubLogin) {
    const note = notes.get(sponsor.githubLogin.toLowerCase());
    if (note) return note;
  }

  for (const handle of sponsor.handles) {
    const note = notes.get(handle);
    if (note) return note;
  }

  return null;
}

function matchesKey(sponsor: PublicSponsor, key: string): boolean {
  if (sponsor.githubLogin?.toLowerCase() === key) return true;
  return sponsor.handles.includes(key);
}
