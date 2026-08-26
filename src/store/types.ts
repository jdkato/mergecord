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
  /** Recurring monthly support in cents. Used for tier thresholds, never displayed. */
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
  markReleaseAnnounced(repository: string, releaseId: number): Promise<boolean>;

  /* OAuth ---------------------------------------------------------------- */
  createOAuthState(state: OAuthState): Promise<void>;
  /** Single-use: returns the state and deletes it, or null if unknown/expired. */
  consumeOAuthState(state: string, now?: Date): Promise<OAuthState | null>;
  pruneExpiredOAuthStates(now?: Date): Promise<number>;

  close(): Promise<void>;
}
