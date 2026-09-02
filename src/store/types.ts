import type { SponsorProvider } from "../config/schema.js";

/**
 * Persistence contract. The bot only ever talks to this interface so that the
 * SQLite implementation can be swapped for PostgreSQL on larger deployments.
 *
 * Platform IDs are stored rather than usernames wherever possible, because
 * usernames change and IDs do not. Logins are cached alongside them purely for
 * display.
 */

export interface IdentityLink {
  discordUserId: string;
  githubUserId: number;
  githubLogin: string;
  linkedAt: Date;
}

export interface SponsorshipRecord {
  provider: SponsorProvider;
  /** Stable account identifier within the provider. */
  providerAccountId: string;
  /** GitHub login when the provider exposes one, used to match to an identity link. */
  githubLogin: string | null;
  /**
   * The handle this sponsorship carries on its own provider — a GitHub login,
   * or an Open Collective slug. Kept alongside `githubLogin` because an Open
   * Collective backer who has published no GitHub profile still has a name and
   * a public page; without this they could only ever be counted, never named.
   */
  handle: string | null;
  /** The provider's own display name, when it has one ("GitBook", not "gitbook"). */
  displayName: string | null;
  /**
   * Whether the sponsorship may be named publicly. Private GitHub sponsorships
   * and incognito Open Collective contributions still count and still grant
   * roles; they are only ever listed as a number.
   */
  isPublic: boolean;
  /** Recurring monthly support in cents. Used for tier thresholds, and shown only if configured. */
  monthlyAmountCents: number;
  active: boolean;
  updatedAt: Date;
}

export interface ContributionRecord {
  githubUserId: number;
  githubLogin: string;
  repository: string;
  mergedPrCount: number;
  firstContributionAt: Date | null;
}

export interface ManualGrant {
  discordUserId: string;
  roleKey: string;
  grantedBy: string;
  reason: string | null;
  grantedAt: Date;
}

export interface EscalationRecord {
  discordMessageId: string;
  /** Null on rows recorded before the channel was stored. */
  channelId: string | null;
  repository: string;
  issueNumber: number;
  issueUrl: string;
  escalatedBy: string;
  escalatedAt: Date;
}

/** One month of activity, for the feed's recap. */
/** What a monthly recap says, once every figure has been gathered. */
export interface MonthlyRecap {
  newContributors: string[];
  mergedPullRequests: number;
  releases: number;
  packages: number;
  newSponsors: number;
}

/** The half of a recap the store can answer from its own rows. */
export interface RecapCounts {
  packages: number;
  newSponsors: number;
}

export interface OAuthState {
  state: string;
  discordUserId: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface Store {
  /* Identity ------------------------------------------------------------- */
  linkIdentity(link: Omit<IdentityLink, "linkedAt">): Promise<void>;
  getLinkByDiscordId(discordUserId: string): Promise<IdentityLink | null>;
  getLinkByGithubId(githubUserId: number): Promise<IdentityLink | null>;
  getLinkByGithubLogin(login: string): Promise<IdentityLink | null>;
  unlinkDiscordUser(discordUserId: string): Promise<boolean>;
  listLinks(): Promise<IdentityLink[]>;

  /* Sponsorship ---------------------------------------------------------- */
  /**
   * Replaces the full known state for one provider. A full replace is what
   * makes reconciliation self-correcting: sponsorships that disappeared
   * upstream are marked inactive even if their cancellation webhook was missed.
   */
  replaceSponsorships(provider: SponsorProvider, records: Omit<SponsorshipRecord, "updatedAt">[]): Promise<void>;
  upsertSponsorship(record: Omit<SponsorshipRecord, "updatedAt">): Promise<void>;
  listActiveSponsorships(): Promise<SponsorshipRecord[]>;
  countActiveSponsors(): Promise<number>;

  /* Contributions -------------------------------------------------------- */
  upsertContribution(record: ContributionRecord): Promise<void>;
  listContributions(githubUserId: number): Promise<ContributionRecord[]>;
  countContributors(): Promise<number>;

  /* Roles ---------------------------------------------------------------- */
  recordGrantedRole(discordUserId: string, roleKey: string): Promise<void>;
  removeGrantedRole(discordUserId: string, roleKey: string): Promise<void>;
  listGrantedRoles(discordUserId: string): Promise<string[]>;

  addManualGrant(grant: Omit<ManualGrant, "grantedAt">): Promise<void>;
  removeManualGrant(discordUserId: string, roleKey: string): Promise<boolean>;
  listManualGrants(discordUserId: string): Promise<ManualGrant[]>;

  /* Announcements -------------------------------------------------------- */
  markMilestoneAnnounced(githubUserId: number, milestone: number): Promise<boolean>;
  /**
   * Claims a first welcome for a sponsor. Returns false if already welcomed,
   * so a redelivered sponsorship webhook cannot post twice.
   */
  markSponsorAnnounced(provider: SponsorProvider, providerAccountId: string): Promise<boolean>;
  markReleaseAnnounced(repository: string, releaseId: number): Promise<boolean>;
  /**
   * Releases a release claim so a later poll can retry it. Used when the
   * announcement itself fails after the claim was taken.
   */
  unmarkReleaseAnnounced(repository: string, releaseId: number): Promise<void>;
  /**
   * Claims a merged pull request for counting. Returns false if it was already
   * counted, which is what keeps a redelivered webhook from double-counting.
   */
  markPullRequestRecorded(repository: string, number: number): Promise<boolean>;
  /**
   * Whether any release has ever been announced. A fresh database answers
   * false, which is how the release poller knows to seed silently rather than
   * replaying a project's entire release history into Discord.
   */
  hasAnnouncedReleases(): Promise<boolean>;

  /* Packages ------------------------------------------------------------- */
  /**
   * Records a package and reports whether this call first saw it, so a newly
   * listed package is announced exactly once.
   */
  markPackageSeen(pkg: {
    name: string;
    owner: string | null;
    repository: string | null;
    /** True while the first sweep claims a registry the bot has never read. */
    seeded?: boolean;
  }): Promise<boolean>;
  /** Packages published under a GitHub owner, matched case-insensitively. */
  countPackagesByOwner(owner: string): Promise<number>;
  /** Every package the registry has ever listed. */
  countPackages(): Promise<number>;

  /* Style discovery -------------------------------------------------------- */
  /**
   * Records a topic-tagged repository and reports whether this call first saw
   * it, so a newly tagged style is announced exactly once.
   */
  markStyleRepoSeen(fullName: string): Promise<boolean>;
  /** Every repository seen carrying the discovery topic. */
  countStyleRepos(): Promise<number>;

  /* Blog ------------------------------------------------------------------ */
  /**
   * Records a blog post and reports whether this call first saw it, so a new
   * post is announced exactly once.
   */
  markBlogPostSeen(guid: string): Promise<boolean>;
  /** Releases a post that could not be announced, so the next sweep retries. */
  forgetBlogPost(guid: string): Promise<void>;

  /* Events ---------------------------------------------------------------- */
  recordScheduledEvent(key: string, discordEventId: string, startsAt: Date): Promise<void>;
  getScheduledEvent(key: string): Promise<{ discordEventId: string; startsAt: Date } | null>;
  forgetScheduledEvent(key: string): Promise<void>;

  /* Showcase -------------------------------------------------------------- */
  recordPromotion(record: {
    discordMessageId: string;
    pullRequestUrl: string;
    pullRequestNumber: number;
    promotedBy: string;
  }): Promise<void>;
  getPromotion(discordMessageId: string): Promise<{ url: string; number: number } | null>;

  /* FAQ ------------------------------------------------------------------- */
  recordFaqPromotion(record: {
    discordMessageId: string;
    question: string;
    pullRequestUrl: string;
    pullRequestNumber: number;
    promotedBy: string;
  }): Promise<void>;
  getFaqPromotion(discordMessageId: string): Promise<{ url: string; number: number } | null>;

  /* Escalation ----------------------------------------------------------- */
  recordEscalation(record: Omit<EscalationRecord, "escalatedAt">): Promise<void>;
  getEscalation(discordMessageId: string): Promise<EscalationRecord | null>;
  /** The escalation that produced an issue, so its closure can report back. */
  findEscalationByIssue(repository: string, issueNumber: number): Promise<EscalationRecord | null>;

  /* Aggregates ------------------------------------------------------------ */
  /** Combined active recurring support, in cents per month. */
  sumActiveMonthlyCents(): Promise<number>;
  /** Activity between two instants, for the monthly recap. */
  recapCounts(start: Date, end: Date): Promise<RecapCounts>;

  /* Durable state -------------------------------------------------------- */
  getState(key: string): Promise<string | null>;
  setState(key: string, value: string): Promise<void>;
  deleteState(key: string): Promise<void>;

  /* OAuth ---------------------------------------------------------------- */
  createOAuthState(state: OAuthState): Promise<void>;
  /** Single-use: returns the state and deletes it, or null if unknown/expired. */
  consumeOAuthState(state: string, now?: Date): Promise<OAuthState | null>;
  pruneExpiredOAuthStates(now?: Date): Promise<number>;

  close(): Promise<void>;
}
