import { z } from "zod";

import { parseDuration } from "../util/duration.js";

/**
 * Configuration is version-controlled YAML. Secrets never live here; they are
 * read from the environment (see `src/config/env.ts`) so that a project can
 * commit its Mergecord config to a public repository.
 */

const durationString = z.string().refine(
  (value) => {
    try {
      parseDuration(value);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Expected a duration like "30s", "15m", "1h", or "1d"' },
);

/** A GitHub repository name, without the owner prefix. */
const repoName = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9._-]+$/, "Expected a bare repository name, without the owner prefix");

/**
 * A repository outside the project's own organization, written `owner/name`.
 *
 * These are stored and referenced in their qualified form throughout, which is
 * also what distinguishes them from the project's own repositories: a name
 * containing a slash is external.
 */
const externalRepoName = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, 'Expected an external repository as "owner/name"');

/** True for a repository outside the project's own organization. */
export function isExternalRepository(repository: string): boolean {
  return repository.includes("/");
}

const roleDefinition = z.object({
  /** The Discord role name. Matched case-insensitively against the guild's roles. */
  name: z.string().min(1),
  /**
   * Role colour as a hex string. Recognition nobody can see is not
   * recognition, and colour is half of how Discord shows it.
   */
  color: z
    .string()
    .regex(/^#?[0-9a-fA-F]{6}$/, 'Expected a hex colour like "#57F287"')
    .optional(),
  /**
   * Show holders in their own section of the member list. This is the other
   * half: a hoisted role is visible at a glance, an unhoisted one is not.
   */
  hoist: z.boolean().optional(),
  /** Once granted, never revoked by reconciliation. Defaults to true for contribution roles. */
  permanent: z.boolean().optional(),
  /** Only ever granted by a maintainer; reconciliation leaves it alone entirely. */
  manual: z.boolean().default(false),
  github: z
    .object({
      merged_pr: z.boolean().default(false),
      minimum_merged_prs: z.number().int().positive().default(1),
      /**
       * Restricts the role to contributions in these repositories, turning it
       * from recognition into a marker of where somebody has worked. Omit to
       * count every project repository.
       */
      repositories: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  github_sponsors: z.boolean().default(false),
  open_collective: z.boolean().default(false),
  /** Earned by publishing a package listed in the project's registry. */
  packages: z.boolean().default(false),
  minimum_packages: z.number().int().positive().default(1),
  /**
   * Minimum recurring monthly support, in whole currency units, for a sponsor
   * tier. Compared against a person's combined recurring monthly support
   * across every provider the role accepts.
   */
  minimum_monthly: z.number().nonnegative().optional(),
});

/** A spotlight note, normalized: the prose plus optional identity of its own. */
export interface SpotlightNote {
  note: string;
  name: string | null;
  url: string | null;
}

export const configSchema = z.object({
  project: z.object({
    name: z.string().min(1),
    url: z.string().url().optional(),
    /** X (Twitter) handle, without the @ — used only to invite follows. */
    twitter: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,15}$/, "Expected a bare X handle, without the @")
      .optional(),
  }),

  github: z.object({
    organization: z.string().min(1),
    /**
     * The account whose GitHub Sponsors are tracked, when it is not the
     * organization itself. Sponsors listings often live on a maintainer's
     * personal account while the repositories live in an organization.
     */
    sponsors_account: z.string().min(1).optional(),
    repositories: z.array(repoName).min(1),
    /**
     * Repositories outside the organization to track for knowledge roles —
     * ecosystem projects, third-party integrations, community styles.
     * Contributions here never count towards project contribution totals.
     */
    external_repositories: z.array(externalRepoName).default([]),
  }),

  opencollective: z
    .object({
      slug: z.string().min(1),
    })
    .optional(),

  sponsors: z
    .object({
      /** The project's own sponsorship page, linked from the /sponsors reply. */
      page_url: z.string().url().optional(),
      /**
       * Sponsors given their own line in /sponsors, rather than a name in the
       * list. A project usually reserves this for the handful of sponsors
       * whose support is load-bearing.
       */
      spotlight: z
        .object({
          /**
           * Minimum recurring monthly support, in whole currency units, to be
           * spotlighted. Omitted means no threshold: only sponsors named in
           * `notes` are spotlighted.
           */
          minimum_monthly: z.number().positive().optional(),
          /** How many spotlights to render at most, newest support first. */
          limit: z.number().int().positive().default(4),
          /**
           * One line on what a sponsor does with the project, keyed by GitHub
           * login or Open Collective slug. A sponsor with a note is
           * spotlighted whatever they give, so support that arrives outside
           * these two platforms can still be credited.
           */
          notes: z
            .record(
              z.string().min(1),
              z.union([
                z.string().min(1),
                z.object({
                  note: z.string().min(1),
                  /** Shown instead of the handle — "Mintlify", not "mintlifydocs". */
                  name: z.string().min(1).optional(),
                  /** Where the spotlight links, e.g. the project's own write-up. */
                  url: z.string().url().optional(),
                }),
              ]),
            )
            .default({}),
        })
        .optional(),
    })
    .optional(),

  discord: z.object({
    guild_id: z.string().regex(/^\d+$/, "Expected a numeric Discord guild ID"),
    channels: z
      .object({
        releases: z.string().optional(),
        project_feed: z.string().optional(),
        status: z.string().optional(),
      })
      .default({}),
  }),

  roles: z.record(z.string().min(1), roleDefinition).default({}),

  faq: z
    .object({
      /** Repository holding the FAQ document, within `github.organization`. */
      repository: repoName,
      path: z.string().min(1).default("docs/guides/faq.md"),
      /** Discord roles permitted to promote. Empty falls back to Manage Messages. */
      allowed_roles: z.array(z.string().min(1)).default([]),
      branch_prefix: z.string().min(1).default("faq/"),
    })
    .optional(),

  onboarding: z
    .object({
      /** Linked from onboarding replies, when the project has one. */
      contributing_url: z.string().url().optional(),
      /** Labels searched for issues to suggest to a newcomer, in order. */
      good_first_issue_labels: z.array(z.string().min(1)).default(["good first issue", "help wanted"]),
      /**
       * Channel to greet new members in. Unset means no greeting at all:
       * a bot that messages every arrival is a bot people mute.
       */
      welcome_channel: z.string().optional(),
    })
    .prefault({}),

  /**
   * Support-channel housekeeping: questions that go unanswered too long are
   * surfaced to the staff channel, and answers the room endorsed are nudged
   * toward the FAQ. Members never see either; the machinery stays backstage.
   */
  support: z
    .object({
      /** The channel where support questions are asked. */
      channel: z.string().min(1),
      /** Where unanswered questions are surfaced — a staff channel. */
      alert_channel: z.string().min(1),
      /** How long a question may sit unanswered before staff hear about it. */
      unanswered_after: durationString.default("4h"),
    })
    .optional(),

  showcase: z
    .object({
      /** Repository holding the adopters list, within `github.organization`. */
      repository: repoName,
      path: z.string().min(1).default("src/lib/data/adopters.json"),
      /**
       * The categories the site accepts. These must match what its own
       * validator allows, or the generated pull request fails CI.
       */
      categories: z.array(z.string().min(1)).min(1),
      /** Discord roles permitted to promote. Empty falls back to Manage Messages. */
      allowed_roles: z.array(z.string().min(1)).default([]),
      branch_prefix: z.string().min(1).default("showcase/"),
    })
    .optional(),

  events: z
    .object({
      /** Repository holding the event list, within `github.organization`. */
      repository: repoName,
      path: z.string().min(1).default("events.json"),
      /** Used when an entry gives a start time but no end; Discord requires one. */
      default_duration_minutes: z.number().int().positive().default(60),
      /** Discord roles permitted to add events. Empty falls back to Manage Events. */
      allowed_roles: z.array(z.string().min(1)).default([]),
    })
    .optional(),

  packages: z
    .object({
      /** Repository holding the registry file, within `github.organization`. */
      repository: repoName,
      /** Path to the registry file, a JSON array of package entries. */
      path: z.string().min(1).default("library.json"),
      /**
       * Owners whose packages do not count towards Package Author. Defaults to
       * the project's own organization, since recognizing maintainers for
       * publishing the project's own packages is not the point.
       */
      exclude_owners: z.array(z.string().min(1)).optional(),
    })
    .optional(),

  /**
   * Algolia DocSearch as the /docs backend, for docs sites that already run
   * it. The credentials are the site's own public search-only key, so unlike
   * GitBook this needs no secret in the environment.
   */
  algolia: z
    .object({
      app_id: z.string().min(1),
      /** The public search-only API key DocSearch ships in the site's JS. */
      search_key: z.string().min(1),
      index: z.string().min(1),
    })
    .optional(),

  /**
   * Announces repositories newly tagged with a GitHub topic in the project
   * feed. Discovery only: topics are self-applied, so nothing here ever
   * drives a role.
   */
  styles: z
    .object({
      github_topic: z.string().min(1),
    })
    .optional(),

  /** Announces new posts from the project's blog, read through its RSS feed. */
  blog: z
    .object({
      feed_url: z.string().url(),
      /** Defaults to the project feed channel. */
      channel: z.string().min(1).optional(),
      /**
       * Posts carrying any of these feed categories are not announced, such
       * as release posts the release card already links. Case-insensitive.
       */
      skip_categories: z.array(z.string().min(1)).default([]),
    })
    .optional(),

  gitbook: z
    .object({
      /** The GitBook space to search. Found in the space's URL or via the API. */
      space_id: z.string().min(1),
      /**
       * Public documentation site, e.g. https://vale.sh. Search results only
       * carry GitBook application URLs, which anyone without edit access
       * cannot open, so this is what makes the links usable.
       */
      site_url: z.string().url().optional(),
    })
    .optional(),

  escalation: z
    .object({
      /**
       * Repository new issues go to unless the maintainer picks another.
       * Must be one of `github.repositories`.
       */
      default_repository: repoName.optional(),
      /**
       * Discord role names permitted to escalate. Empty means the command's
       * own Manage Messages requirement is the only gate.
       */
      allowed_roles: z.array(z.string().min(1)).default([]),
      /** Labels applied to every issue opened this way. */
      labels: z.array(z.string().min(1)).default([]),
      /**
       * Include a link back to the originating Discord message. Turn this off
       * for a server whose channels are not public.
       */
      link_back: z.boolean().default(true),
    })
    .prefault({}),

  feed: z
    .object({
      /**
       * Labels that make a merged pull request worth posting to the feed.
       * Empty by default: the feed's value is what it leaves out, so a project
       * has to opt in to significant-PR posts rather than opt out.
       */
      significant_pr_labels: z.array(z.string().min(1)).default([]),
      /** Welcome new sponsors. Private sponsorships are never named. */
      announce_new_sponsors: z.boolean().default(true),
      /** Post a one-message recap of the previous month's activity. */
      monthly_recap: z.boolean().default(false),
    })
    .prefault({}),

  schedule: z
    .object({
      reconcile: durationString.default("1h"),
      support: durationString.default("30m"),
      releases: durationString.default("15m"),
      dashboard: durationString.default("15m"),
      events: durationString.default("1h"),
      blog: durationString.default("1h"),
    })
    .prefault({}),

  privacy: z
    .object({
      /**
       * Sponsorship amounts are private by default. Enabling this only affects
       * what the bot is willing to render; amounts are always stored so that
       * tier thresholds can be evaluated.
       */
      public_sponsor_amounts: z.boolean().default(false),
      /**
       * Show the combined recurring monthly total on the dashboard. An
       * aggregate, never per-sponsor — many projects publish this figure on
       * their own site while keeping individual amounts private.
       */
      public_funding_total: z.boolean().default(false),
    })
    .prefault({}),
});

export type RawConfig = z.infer<typeof configSchema>;

/* -------------------------------------------------------------------------- */
/* Normalized shapes                                                          */
/* -------------------------------------------------------------------------- */

export type SponsorProvider = "github_sponsors" | "open_collective";

/** How a role is earned, resolved from the declarative YAML flags. */
export type RoleCriterion =
  | { kind: "manual" }
  | { kind: "contribution"; minimumMergedPrs: number; repositories: string[] | null }
  | { kind: "sponsor"; providers: SponsorProvider[]; minimumMonthlyCents: number }
  | { kind: "package"; minimumPackages: number };

export interface RoleConfig {
  /** The key used in the YAML map, e.g. `gold_sponsor`. */
  key: string;
  /** The Discord role name to look for in the guild. */
  name: string;
  /** Colour as an integer, or null to leave whatever the guild already has. */
  color: number | null;
  /** Whether to show holders separately, or null to leave it alone. */
  hoist: boolean | null;
  /** Reconciliation never removes a permanent role once it has been granted. */
  permanent: boolean;
  criterion: RoleCriterion;
}

export interface MergecordConfig {
  project: { name: string; url?: string; twitter?: string };
  github: {
    organization: string;
    /** The account whose Sponsors are tracked; defaults to the organization. */
    sponsorsAccount: string;
    repositories: string[];
    externalRepositories: string[];
  };
  openCollective?: { slug: string };
  discord: {
    guildId: string;
    channels: { releases?: string; projectFeed?: string; status?: string };
  };
  roles: RoleConfig[];
  faq?: {
    repository: string;
    path: string;
    allowedRoles: string[];
    branchPrefix: string;
  };
  onboarding: {
    contributingUrl: string | null;
    goodFirstIssueLabels: string[];
    welcomeChannel: string | null;
  };
  showcase?: {
    repository: string;
    path: string;
    categories: string[];
    allowedRoles: string[];
    branchPrefix: string;
  };
  events?: { repository: string; path: string; defaultDurationMinutes: number; allowedRoles: string[] };
  packages?: { repository: string; path: string; excludeOwners: string[] };
  gitbook?: { spaceId: string; siteUrl: string | null };
  algolia?: { appId: string; searchKey: string; index: string };
  styles?: { githubTopic: string };
  blog?: { feedUrl: string; channel: string | null; skipCategories: string[] };
  escalation: {
    /** Null when no default is configured and the project has several repos. */
    defaultRepository: string | null;
    allowedRoles: string[];
    labels: string[];
    linkBack: boolean;
  };
  feed: { significantPrLabels: string[]; announceNewSponsors: boolean; monthlyRecap: boolean };
  schedule: {
    reconcileMs: number;
    releasesMs: number;
    dashboardMs: number;
    eventsMs: number;
    supportMs: number;
    blogMs: number;
  };
  support?: { channel: string; alertChannel: string; unansweredAfterMs: number };
  privacy: { publicSponsorAmounts: boolean; publicFundingTotal: boolean };
  sponsors: {
    pageUrl: string | null;
    /** Null when the project has not opted into a spotlight section. */
    spotlight: {
      /** Null when only `notes` decides who is spotlighted. */
      minimumMonthlyCents: number | null;
      limit: number;
      /** Keyed by lowercased GitHub login or Open Collective slug. */
      notes: Map<string, SpotlightNote>;
    } | null;
  };
}

export class ConfigError extends Error {}

function resolveCriterion(key: string, role: z.infer<typeof roleDefinition>): RoleCriterion {
  if (role.manual) return { kind: "manual" };

  const providers: SponsorProvider[] = [];
  if (role.github_sponsors) providers.push("github_sponsors");
  if (role.open_collective) providers.push("open_collective");

  const wantsContribution = role.github?.merged_pr ?? false;
  const wantsPackages = role.packages;

  // Each role answers one question. Combining them would make a person's
  // standing depend on an intersection nobody asked for.
  const declared = [providers.length > 0, wantsContribution, wantsPackages].filter(Boolean).length;
  if (declared > 1) {
    throw new ConfigError(
      `Role ${JSON.stringify(key)} combines more than one kind of criterion; ` +
        "split it into separate roles so that a person can hold each independently",
    );
  }

  if (wantsPackages) {
    return { kind: "package", minimumPackages: role.minimum_packages };
  }

  if (providers.length > 0) {
    return {
      kind: "sponsor",
      providers,
      // Config expresses whole currency units; cents avoid float comparisons.
      minimumMonthlyCents: Math.round((role.minimum_monthly ?? 0) * 100),
    };
  }

  if (wantsContribution) {
    return {
      kind: "contribution",
      minimumMergedPrs: role.github?.minimum_merged_prs ?? 1,
      repositories: role.github?.repositories ?? null,
    };
  }

  throw new ConfigError(
    `Role ${JSON.stringify(key)} has no criteria; set "manual: true" for a ` +
      'maintainer-assigned role, or give it a "github" or sponsorship criterion',
  );
}

/** Turns validated YAML into the shape the rest of the bot consumes. */
export function normalize(raw: RawConfig): MergecordConfig {
  const roles: RoleConfig[] = Object.entries(raw.roles).map(([key, role]) => {
    const criterion = resolveCriterion(key, role);
    return {
      key,
      name: role.name,
      // Unset means "leave it as it is" rather than "make it default", so the
      // bot never quietly restyles a role somebody arranged deliberately.
      color: role.color ? Number.parseInt(role.color.replace(/^#/, ""), 16) : null,
      hoist: role.hoist ?? null,
      // Contribution and package roles default to permanent: both describe
      // something a person did. Sponsor roles describe a present state and
      // default to revocable.
      permanent:
        role.permanent ?? (criterion.kind === "contribution" || criterion.kind === "package"),
      criterion,
    };
  });

  const duplicate = findDuplicateRoleName(roles);
  if (duplicate) {
    throw new ConfigError(
      `Two roles both map to the Discord role ${JSON.stringify(duplicate)}; role names must be unique`,
    );
  }

  const known = new Set([...raw.github.repositories, ...raw.github.external_repositories]);
  for (const role of roles) {
    if (role.criterion.kind !== "contribution" || !role.criterion.repositories) continue;

    for (const repository of role.criterion.repositories) {
      if (!known.has(repository)) {
        throw new ConfigError(
          `Role ${JSON.stringify(role.key)} is scoped to ${JSON.stringify(repository)}, which is not ` +
            "listed in github.repositories or github.external_repositories",
        );
      }
    }

    if (role.criterion.repositories.length === 0) {
      throw new ConfigError(
        `Role ${JSON.stringify(role.key)} lists no repositories; omit the key to count them all`,
      );
    }
  }

  const defaultRepo = raw.escalation.default_repository;
  if (defaultRepo && !raw.github.repositories.includes(defaultRepo)) {
    throw new ConfigError(
      `escalation.default_repository is ${JSON.stringify(defaultRepo)}, which is not listed in ` +
        "github.repositories",
    );
  }

  const needsRegistry = roles.some((role) => role.criterion.kind === "package");
  if (needsRegistry && !raw.packages) {
    throw new ConfigError(
      'A role is earned by publishing packages but no "packages.repository" is configured',
    );
  }

  const needsOpenCollective = roles.some(
    (role) => role.criterion.kind === "sponsor" && role.criterion.providers.includes("open_collective"),
  );
  if (needsOpenCollective && !raw.opencollective) {
    throw new ConfigError(
      'A role requires Open Collective sponsorship but no "opencollective.slug" is configured',
    );
  }

  const config: MergecordConfig = {
    project: {
      name: raw.project.name,
      ...(raw.project.url ? { url: raw.project.url } : {}),
      ...(raw.project.twitter ? { twitter: raw.project.twitter } : {}),
    },
    github: {
      organization: raw.github.organization,
      sponsorsAccount: raw.github.sponsors_account ?? raw.github.organization,
      repositories: raw.github.repositories,
      externalRepositories: raw.github.external_repositories,
    },
    discord: {
      guildId: raw.discord.guild_id,
      channels: {
        ...(raw.discord.channels.releases ? { releases: raw.discord.channels.releases } : {}),
        ...(raw.discord.channels.project_feed ? { projectFeed: raw.discord.channels.project_feed } : {}),
        ...(raw.discord.channels.status ? { status: raw.discord.channels.status } : {}),
      },
    },
    roles,
    escalation: {
      // With a single repository there is nothing to choose, so it doubles as
      // the default without needing to be configured.
      defaultRepository:
        raw.escalation.default_repository ??
        (raw.github.repositories.length === 1 ? raw.github.repositories[0]! : null),
      allowedRoles: raw.escalation.allowed_roles,
      labels: raw.escalation.labels,
      linkBack: raw.escalation.link_back,
    },
    feed: {
      // Compared case-insensitively; GitHub labels are not case-normalized.
      significantPrLabels: raw.feed.significant_pr_labels.map((label) => label.toLowerCase()),
      announceNewSponsors: raw.feed.announce_new_sponsors,
      monthlyRecap: raw.feed.monthly_recap,
    },
    onboarding: {
      contributingUrl: raw.onboarding.contributing_url ?? null,
      goodFirstIssueLabels: raw.onboarding.good_first_issue_labels,
      welcomeChannel: raw.onboarding.welcome_channel ?? null,
    },
    schedule: {
      eventsMs: parseDuration(raw.schedule.events),
      reconcileMs: parseDuration(raw.schedule.reconcile),
      releasesMs: parseDuration(raw.schedule.releases),
      supportMs: parseDuration(raw.schedule.support),
      dashboardMs: parseDuration(raw.schedule.dashboard),
      blogMs: parseDuration(raw.schedule.blog),
    },
    privacy: {
      publicSponsorAmounts: raw.privacy.public_sponsor_amounts,
      publicFundingTotal: raw.privacy.public_funding_total,
    },
    sponsors: {
      pageUrl: raw.sponsors?.page_url ?? null,
      spotlight: raw.sponsors?.spotlight
        ? {
            minimumMonthlyCents:
              raw.sponsors.spotlight.minimum_monthly === undefined
                ? null
                : Math.round(raw.sponsors.spotlight.minimum_monthly * 100),
            limit: raw.sponsors.spotlight.limit,
            // Handles are compared lowercased, since neither platform treats
            // them as case-sensitive but people write them either way.
            notes: new Map(
              Object.entries(raw.sponsors.spotlight.notes).map(([handle, note]) => [
                handle.toLowerCase(),
                typeof note === "string"
                  ? { note, name: null, url: null }
                  : { note: note.note, name: note.name ?? null, url: note.url ?? null },
              ]),
            ),
          }
        : null,
    },
  };

  if (raw.opencollective) config.openCollective = raw.opencollective;

  if (raw.support) {
    config.support = {
      channel: raw.support.channel,
      alertChannel: raw.support.alert_channel,
      unansweredAfterMs: parseDuration(raw.support.unanswered_after),
    };
  }

  if (raw.faq) {
    config.faq = {
      repository: raw.faq.repository,
      path: raw.faq.path,
      allowedRoles: raw.faq.allowed_roles,
      branchPrefix: raw.faq.branch_prefix,
    };
  }

  if (raw.showcase) {
    config.showcase = {
      repository: raw.showcase.repository,
      path: raw.showcase.path,
      categories: raw.showcase.categories,
      allowedRoles: raw.showcase.allowed_roles,
      branchPrefix: raw.showcase.branch_prefix,
    };
  }

  if (raw.events) {
    config.events = {
      repository: raw.events.repository,
      path: raw.events.path,
      defaultDurationMinutes: raw.events.default_duration_minutes,
      allowedRoles: raw.events.allowed_roles,
    };
  }

  if (raw.packages) {
    config.packages = {
      repository: raw.packages.repository,
      path: raw.packages.path,
      excludeOwners: raw.packages.exclude_owners ?? [raw.github.organization],
    };
  }

  if (raw.gitbook) {
    config.gitbook = { spaceId: raw.gitbook.space_id, siteUrl: raw.gitbook.site_url ?? null };
  }

  if (raw.algolia) {
    config.algolia = {
      appId: raw.algolia.app_id,
      searchKey: raw.algolia.search_key,
      index: raw.algolia.index,
    };
  }

  if (raw.styles) {
    config.styles = { githubTopic: raw.styles.github_topic };
  }

  if (raw.blog) {
    config.blog = {
      feedUrl: raw.blog.feed_url,
      channel: raw.blog.channel ?? null,
      skipCategories: raw.blog.skip_categories,
    };
  }

  return config;
}

function findDuplicateRoleName(roles: RoleConfig[]): string | null {
  const seen = new Set<string>();
  for (const role of roles) {
    const key = role.name.toLowerCase();
    if (seen.has(key)) return role.name;
    seen.add(key);
  }
  return null;
}
