import BetterSqlite3, { type Database } from "better-sqlite3";

import type { SponsorProvider } from "../config/schema.js";
import { migrate } from "./migrations.js";
import type {
  ContributionRecord,
  EscalationRecord,
  IdentityLink,
  ManualGrant,
  RecapCounts,
  OAuthState,
  SponsorshipRecord,
  Store,
} from "./types.js";

/** Dates cross the SQLite boundary as epoch milliseconds. */
const toEpoch = (date: Date): number => date.getTime();
const fromEpoch = (value: number): Date => new Date(value);
const fromNullableEpoch = (value: number | null): Date | null =>
  value === null ? null : new Date(value);

interface IdentityRow {
  discord_user_id: string;
  github_user_id: number;
  github_login: string;
  linked_at: number;
}

interface SponsorshipRow {
  provider: string;
  provider_account_id: string;
  github_login: string | null;
  handle: string | null;
  display_name: string | null;
  is_public: number;
  monthly_amount_cents: number;
  active: number;
  updated_at: number;
}

interface ContributionRow {
  github_user_id: number;
  repository: string;
  github_login: string;
  merged_pr_count: number;
  first_contribution_at: number | null;
}

interface ManualGrantRow {
  discord_user_id: string;
  role_key: string;
  granted_by: string;
  reason: string | null;
  granted_at: number;
}

interface EscalationRow {
  discord_message_id: string;
  channel_id: string | null;
  repository: string;
  issue_number: number;
  issue_url: string;
  escalated_by: string;
  escalated_at: number;
}

interface OAuthStateRow {
  state: string;
  discord_user_id: string;
  created_at: number;
  expires_at: number;
}

function toIdentityLink(row: IdentityRow): IdentityLink {
  return {
    discordUserId: row.discord_user_id,
    githubUserId: row.github_user_id,
    githubLogin: row.github_login,
    linkedAt: fromEpoch(row.linked_at),
  };
}

function toSponsorship(row: SponsorshipRow): SponsorshipRecord {
  return {
    provider: row.provider as SponsorProvider,
    providerAccountId: row.provider_account_id,
    githubLogin: row.github_login,
    handle: row.handle,
    displayName: row.display_name,
    isPublic: row.is_public === 1,
    monthlyAmountCents: row.monthly_amount_cents,
    active: row.active === 1,
    updatedAt: fromEpoch(row.updated_at),
  };
}

function toContribution(row: ContributionRow): ContributionRecord {
  return {
    githubUserId: row.github_user_id,
    githubLogin: row.github_login,
    repository: row.repository,
    mergedPrCount: row.merged_pr_count,
    firstContributionAt: fromNullableEpoch(row.first_contribution_at),
  };
}

export class SqliteStore implements Store {
  private readonly db: Database;

  private constructor(db: Database) {
    this.db = db;
  }

  static open(path: string): SqliteStore {
    const db = new BetterSqlite3(path);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    migrate(db);
    return new SqliteStore(db);
  }

  /* Identity ------------------------------------------------------------- */

  async linkIdentity(link: Omit<IdentityLink, "linkedAt">): Promise<void> {
    // A GitHub account may only be claimed by one Discord account, and vice
    // versa. Re-linking the same pair refreshes the cached login.
    this.db.transaction(() => {
      this.db
        .prepare("DELETE FROM identity_links WHERE github_user_id = ? AND discord_user_id != ?")
        .run(link.githubUserId, link.discordUserId);
      this.db
        .prepare(
          `INSERT INTO identity_links (discord_user_id, github_user_id, github_login, linked_at)
           VALUES (@discordUserId, @githubUserId, @githubLogin, @linkedAt)
           ON CONFLICT (discord_user_id) DO UPDATE SET
             github_user_id = excluded.github_user_id,
             github_login   = excluded.github_login,
             linked_at      = excluded.linked_at`,
        )
        .run({ ...link, linkedAt: toEpoch(new Date()) });
    })();
  }

  async getLinkByDiscordId(discordUserId: string): Promise<IdentityLink | null> {
    const row = this.db
      .prepare("SELECT * FROM identity_links WHERE discord_user_id = ?")
      .get(discordUserId) as IdentityRow | undefined;
    return row ? toIdentityLink(row) : null;
  }

  async getLinkByGithubId(githubUserId: number): Promise<IdentityLink | null> {
    const row = this.db
      .prepare("SELECT * FROM identity_links WHERE github_user_id = ?")
      .get(githubUserId) as IdentityRow | undefined;
    return row ? toIdentityLink(row) : null;
  }

  async getLinkByGithubLogin(login: string): Promise<IdentityLink | null> {
    const row = this.db
      .prepare("SELECT * FROM identity_links WHERE github_login = ? COLLATE NOCASE")
      .get(login) as IdentityRow | undefined;
    return row ? toIdentityLink(row) : null;
  }

  async unlinkDiscordUser(discordUserId: string): Promise<boolean> {
    const result = this.db
      .prepare("DELETE FROM identity_links WHERE discord_user_id = ?")
      .run(discordUserId);
    return result.changes > 0;
  }

  async listLinks(): Promise<IdentityLink[]> {
    const rows = this.db.prepare("SELECT * FROM identity_links").all() as IdentityRow[];
    return rows.map(toIdentityLink);
  }

  /* Sponsorship ---------------------------------------------------------- */

  async replaceSponsorships(
    provider: SponsorProvider,
    records: Omit<SponsorshipRecord, "updatedAt">[],
  ): Promise<void> {
    const now = toEpoch(new Date());
    const upsert = this.db.prepare(
      `INSERT INTO sponsorships
         (provider, provider_account_id, github_login, handle, display_name, is_public,
          monthly_amount_cents, active, updated_at)
       VALUES (@provider, @providerAccountId, @githubLogin, @handle, @displayName, @isPublic,
               @monthlyAmountCents, @active, @updatedAt)
       ON CONFLICT (provider, provider_account_id) DO UPDATE SET
         github_login         = excluded.github_login,
         handle               = excluded.handle,
         display_name         = excluded.display_name,
         is_public            = excluded.is_public,
         monthly_amount_cents = excluded.monthly_amount_cents,
         active               = excluded.active,
         updated_at           = excluded.updated_at`,
    );

    this.db.transaction(() => {
      // Anything not present in this snapshot is no longer sponsoring. Marking
      // rather than deleting preserves the fact that they once did.
      this.db
        .prepare("UPDATE sponsorships SET active = 0, updated_at = ? WHERE provider = ?")
        .run(now, provider);

      for (const record of records) {
        upsert.run({
          provider,
          providerAccountId: record.providerAccountId,
          githubLogin: record.githubLogin,
          handle: record.handle,
          displayName: record.displayName,
          isPublic: record.isPublic ? 1 : 0,
          monthlyAmountCents: record.monthlyAmountCents,
          active: record.active ? 1 : 0,
          updatedAt: now,
        });
      }
    })();
  }

  async upsertSponsorship(record: Omit<SponsorshipRecord, "updatedAt">): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO sponsorships
           (provider, provider_account_id, github_login, handle, display_name, is_public,
            monthly_amount_cents, active, updated_at)
         VALUES (@provider, @providerAccountId, @githubLogin, @handle, @displayName, @isPublic,
                 @monthlyAmountCents, @active, @updatedAt)
         ON CONFLICT (provider, provider_account_id) DO UPDATE SET
           github_login         = excluded.github_login,
           handle               = excluded.handle,
           display_name         = excluded.display_name,
           is_public            = excluded.is_public,
           monthly_amount_cents = excluded.monthly_amount_cents,
           active               = excluded.active,
           updated_at           = excluded.updated_at`,
      )
      .run({
        provider: record.provider,
        providerAccountId: record.providerAccountId,
        githubLogin: record.githubLogin,
        handle: record.handle,
        displayName: record.displayName,
        isPublic: record.isPublic ? 1 : 0,
        monthlyAmountCents: record.monthlyAmountCents,
        active: record.active ? 1 : 0,
        updatedAt: toEpoch(new Date()),
      });
  }

  async listActiveSponsorships(): Promise<SponsorshipRecord[]> {
    const rows = this.db
      .prepare("SELECT * FROM sponsorships WHERE active = 1")
      .all() as SponsorshipRow[];
    return rows.map(toSponsorship);
  }

  async countActiveSponsors(): Promise<number> {
    // Someone sponsoring through both providers is one supporter, not two.
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM (
           SELECT COALESCE(LOWER(github_login), provider || ':' || provider_account_id) AS identity
           FROM sponsorships WHERE active = 1
           GROUP BY identity
         )`,
      )
      .get() as { count: number };
    return row.count;
  }

  /* Contributions -------------------------------------------------------- */

  async upsertContribution(record: ContributionRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO contributions
           (github_user_id, repository, github_login, merged_pr_count, first_contribution_at)
         VALUES (@githubUserId, @repository, @githubLogin, @mergedPrCount, @firstContributionAt)
         ON CONFLICT (github_user_id, repository) DO UPDATE SET
           github_login    = excluded.github_login,
           merged_pr_count = excluded.merged_pr_count,
           -- Keep the earliest known first contribution.
           first_contribution_at = MIN(
             COALESCE(contributions.first_contribution_at, excluded.first_contribution_at),
             COALESCE(excluded.first_contribution_at, contributions.first_contribution_at)
           )`,
      )
      .run({
        githubUserId: record.githubUserId,
        repository: record.repository,
        githubLogin: record.githubLogin,
        mergedPrCount: record.mergedPrCount,
        firstContributionAt: record.firstContributionAt ? toEpoch(record.firstContributionAt) : null,
      });
  }

  async listContributions(githubUserId: number): Promise<ContributionRecord[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM contributions WHERE github_user_id = ? ORDER BY merged_pr_count DESC, repository ASC",
      )
      .all(githubUserId) as ContributionRow[];
    return rows.map(toContribution);
  }

  async countContributors(): Promise<number> {
    const row = this.db
      .prepare(
        // Third-party repositories are stored as "owner/name"; they are
        // knowledge rather than contributions to this project.
        `SELECT COUNT(DISTINCT github_user_id) AS count FROM contributions
         WHERE merged_pr_count > 0 AND repository NOT LIKE '%/%'`,
      )
      .get() as { count: number };
    return row.count;
  }

  /* Roles ---------------------------------------------------------------- */

  async recordGrantedRole(discordUserId: string, roleKey: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO granted_roles (discord_user_id, role_key, granted_at)
         VALUES (?, ?, ?)
         ON CONFLICT (discord_user_id, role_key) DO NOTHING`,
      )
      .run(discordUserId, roleKey, toEpoch(new Date()));
  }

  async removeGrantedRole(discordUserId: string, roleKey: string): Promise<void> {
    this.db
      .prepare("DELETE FROM granted_roles WHERE discord_user_id = ? AND role_key = ?")
      .run(discordUserId, roleKey);
  }

  async listGrantedRoles(discordUserId: string): Promise<string[]> {
    const rows = this.db
      .prepare("SELECT role_key FROM granted_roles WHERE discord_user_id = ?")
      .all(discordUserId) as { role_key: string }[];
    return rows.map((row) => row.role_key);
  }

  async addManualGrant(grant: Omit<ManualGrant, "grantedAt">): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO manual_grants (discord_user_id, role_key, granted_by, reason, granted_at)
         VALUES (@discordUserId, @roleKey, @grantedBy, @reason, @grantedAt)
         ON CONFLICT (discord_user_id, role_key) DO UPDATE SET
           granted_by = excluded.granted_by,
           reason     = excluded.reason,
           granted_at = excluded.granted_at`,
      )
      .run({ ...grant, grantedAt: toEpoch(new Date()) });
  }

  async removeManualGrant(discordUserId: string, roleKey: string): Promise<boolean> {
    const result = this.db
      .prepare("DELETE FROM manual_grants WHERE discord_user_id = ? AND role_key = ?")
      .run(discordUserId, roleKey);
    return result.changes > 0;
  }

  async listManualGrants(discordUserId: string): Promise<ManualGrant[]> {
    const rows = this.db
      .prepare("SELECT * FROM manual_grants WHERE discord_user_id = ?")
      .all(discordUserId) as ManualGrantRow[];
    return rows.map((row) => ({
      discordUserId: row.discord_user_id,
      roleKey: row.role_key,
      grantedBy: row.granted_by,
      reason: row.reason,
      grantedAt: fromEpoch(row.granted_at),
    }));
  }

  /* Announcements -------------------------------------------------------- */

  /** Returns true when this call is the one that claimed the announcement. */
  async markMilestoneAnnounced(githubUserId: number, milestone: number): Promise<boolean> {
    const result = this.db
      .prepare(
        `INSERT INTO announced_milestones (github_user_id, milestone, announced_at)
         VALUES (?, ?, ?)
         ON CONFLICT (github_user_id, milestone) DO NOTHING`,
      )
      .run(githubUserId, milestone, toEpoch(new Date()));
    return result.changes > 0;
  }

  async markReleaseAnnounced(repository: string, releaseId: number): Promise<boolean> {
    const result = this.db
      .prepare(
        `INSERT INTO announced_releases (repository, release_id, announced_at)
         VALUES (?, ?, ?)
         ON CONFLICT (repository, release_id) DO NOTHING`,
      )
      .run(repository, releaseId, toEpoch(new Date()));
    return result.changes > 0;
  }

  async markSponsorAnnounced(
    provider: SponsorProvider,
    providerAccountId: string,
  ): Promise<boolean> {
    const result = this.db
      .prepare(
        `INSERT INTO announced_sponsors (provider, provider_account_id, announced_at)
         VALUES (?, ?, ?)
         ON CONFLICT (provider, provider_account_id) DO NOTHING`,
      )
      .run(provider, providerAccountId, toEpoch(new Date()));
    return result.changes > 0;
  }

  async unmarkReleaseAnnounced(repository: string, releaseId: number): Promise<void> {
    this.db
      .prepare("DELETE FROM announced_releases WHERE repository = ? AND release_id = ?")
      .run(repository, releaseId);
  }

  async markPullRequestRecorded(repository: string, number: number): Promise<boolean> {
    const result = this.db
      .prepare(
        `INSERT INTO recorded_pull_requests (repository, number, recorded_at)
         VALUES (?, ?, ?)
         ON CONFLICT (repository, number) DO NOTHING`,
      )
      .run(repository, number, toEpoch(new Date()));
    return result.changes > 0;
  }

  async hasAnnouncedReleases(): Promise<boolean> {
    const row = this.db
      .prepare("SELECT EXISTS (SELECT 1 FROM announced_releases) AS present")
      .get() as { present: number };
    return row.present === 1;
  }

  /* Packages ------------------------------------------------------------- */

  async markPackageSeen(pkg: {
    name: string;
    owner: string | null;
    repository: string | null;
    /** True while the first sweep claims a registry the bot has never read. */
    seeded?: boolean;
  }): Promise<boolean> {
    // An upsert cannot distinguish a first sighting from a refresh, and that
    // distinction is the whole point: it decides whether to announce.
    return this.db.transaction(() => {
      const existing = this.db.prepare("SELECT 1 FROM known_packages WHERE name = ?").get(pkg.name);

      if (existing) {
        // Ownership can move between accounts; the first-seen date cannot.
        this.db
          .prepare("UPDATE known_packages SET owner = ?, repository = ? WHERE name = ?")
          .run(pkg.owner, pkg.repository, pkg.name);
        return false;
      }

      this.db
        .prepare(
          `INSERT INTO known_packages (name, owner, repository, first_seen_at, seeded)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(pkg.name, pkg.owner, pkg.repository, toEpoch(new Date()), pkg.seeded ? 1 : 0);
      return true;
    })();
  }

  async countPackagesByOwner(owner: string): Promise<number> {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM known_packages WHERE owner = ? COLLATE NOCASE")
      .get(owner) as { count: number };
    return row.count;
  }

  async countPackages(): Promise<number> {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM known_packages").get() as { count: number };
    return row.count;
  }

  /* Style discovery -------------------------------------------------------- */

  async countStyleRepos(): Promise<number> {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM known_style_repos").get() as { count: number };
    return row.count;
  }

  async markStyleRepoSeen(fullName: string): Promise<boolean> {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO known_style_repos (full_name, first_seen_at) VALUES (?, ?)")
      .run(fullName, toEpoch(new Date()));
    return result.changes === 1;
  }

  /* Blog ------------------------------------------------------------------ */

  async markBlogPostSeen(guid: string): Promise<boolean> {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO known_blog_posts (guid, first_seen_at) VALUES (?, ?)")
      .run(guid, toEpoch(new Date()));
    return result.changes === 1;
  }

  async forgetBlogPost(guid: string): Promise<void> {
    this.db.prepare("DELETE FROM known_blog_posts WHERE guid = ?").run(guid);
  }

  /* Events ---------------------------------------------------------------- */

  async recordScheduledEvent(key: string, discordEventId: string, startsAt: Date): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO scheduled_events (event_key, discord_event_id, starts_at, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (event_key) DO UPDATE SET
           discord_event_id = excluded.discord_event_id,
           starts_at        = excluded.starts_at`,
      )
      .run(key, discordEventId, toEpoch(startsAt), toEpoch(new Date()));
  }

  async getScheduledEvent(key: string): Promise<{ discordEventId: string; startsAt: Date } | null> {
    const row = this.db
      .prepare("SELECT discord_event_id, starts_at FROM scheduled_events WHERE event_key = ?")
      .get(key) as { discord_event_id: string; starts_at: number } | undefined;

    return row ? { discordEventId: row.discord_event_id, startsAt: fromEpoch(row.starts_at) } : null;
  }

  async forgetScheduledEvent(key: string): Promise<void> {
    this.db.prepare("DELETE FROM scheduled_events WHERE event_key = ?").run(key);
  }

  /* Showcase -------------------------------------------------------------- */

  async recordPromotion(record: {
    discordMessageId: string;
    pullRequestUrl: string;
    pullRequestNumber: number;
    promotedBy: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO promoted_messages
           (discord_message_id, pull_request_url, pull_request_number, promoted_by, promoted_at)
         VALUES (@discordMessageId, @pullRequestUrl, @pullRequestNumber, @promotedBy, @promotedAt)
         ON CONFLICT (discord_message_id) DO NOTHING`,
      )
      .run({ ...record, promotedAt: toEpoch(new Date()) });
  }

  async getPromotion(discordMessageId: string): Promise<{ url: string; number: number } | null> {
    const row = this.db
      .prepare(
        "SELECT pull_request_url, pull_request_number FROM promoted_messages WHERE discord_message_id = ?",
      )
      .get(discordMessageId) as { pull_request_url: string; pull_request_number: number } | undefined;

    return row ? { url: row.pull_request_url, number: row.pull_request_number } : null;
  }

  /* FAQ ------------------------------------------------------------------- */

  async recordFaqPromotion(record: {
    discordMessageId: string;
    question: string;
    pullRequestUrl: string;
    pullRequestNumber: number;
    promotedBy: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO faq_promotions
           (discord_message_id, question, pull_request_url, pull_request_number, promoted_by, promoted_at)
         VALUES (@discordMessageId, @question, @pullRequestUrl, @pullRequestNumber, @promotedBy, @promotedAt)
         ON CONFLICT (discord_message_id) DO NOTHING`,
      )
      .run({ ...record, promotedAt: toEpoch(new Date()) });
  }

  async getFaqPromotion(discordMessageId: string): Promise<{ url: string; number: number } | null> {
    const row = this.db
      .prepare(
        "SELECT pull_request_url, pull_request_number FROM faq_promotions WHERE discord_message_id = ?",
      )
      .get(discordMessageId) as { pull_request_url: string; pull_request_number: number } | undefined;

    return row ? { url: row.pull_request_url, number: row.pull_request_number } : null;
  }

  /* Escalation ----------------------------------------------------------- */

  async recordEscalation(record: Omit<EscalationRecord, "escalatedAt">): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO escalated_messages
           (discord_message_id, channel_id, repository, issue_number, issue_url, escalated_by, escalated_at)
         VALUES (@discordMessageId, @channelId, @repository, @issueNumber, @issueUrl, @escalatedBy, @escalatedAt)
         ON CONFLICT (discord_message_id) DO NOTHING`,
      )
      .run({ ...record, escalatedAt: toEpoch(new Date()) });
  }

  async getEscalation(discordMessageId: string): Promise<EscalationRecord | null> {
    const row = this.db
      .prepare("SELECT * FROM escalated_messages WHERE discord_message_id = ?")
      .get(discordMessageId) as EscalationRow | undefined;

    return row
      ? {
          discordMessageId: row.discord_message_id,
          channelId: row.channel_id ?? null,
          repository: row.repository,
          issueNumber: row.issue_number,
          issueUrl: row.issue_url,
          escalatedBy: row.escalated_by,
          escalatedAt: fromEpoch(row.escalated_at),
        }
      : null;
  }

  async findEscalationByIssue(repository: string, issueNumber: number): Promise<EscalationRecord | null> {
    const row = this.db
      .prepare("SELECT * FROM escalated_messages WHERE repository = ? AND issue_number = ?")
      .get(repository, issueNumber) as EscalationRow | undefined;

    return row
      ? {
          discordMessageId: row.discord_message_id,
          channelId: row.channel_id ?? null,
          repository: row.repository,
          issueNumber: row.issue_number,
          issueUrl: row.issue_url,
          escalatedBy: row.escalated_by,
          escalatedAt: fromEpoch(row.escalated_at),
        }
      : null;
  }

  /* Aggregates ------------------------------------------------------------ */

  async sumActiveMonthlyCents(): Promise<number> {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(monthly_amount_cents), 0) AS total FROM sponsorships WHERE active = 1")
      .get() as { total: number };
    return row.total;
  }

  /**
   * The part of a recap the store can answer honestly.
   *
   * Everything else it holds is bookkeeping — when a release was claimed,
   * when a pull request was recorded — which says when the bot ran, not when
   * anything happened. Those figures come from GitHub instead.
   *
   * A newly listed package and a newly announced sponsor are different: both
   * rows are written the moment the thing becomes true, so their timestamps
   * mean what a recap needs them to mean. Rows claimed by the silent first
   * sweep are excluded, since a registry read for the first time is not a
   * month's worth of new packages.
   */
  async recapCounts(start: Date, end: Date): Promise<RecapCounts> {
    const range = { start: toEpoch(start), end: toEpoch(end) };
    const count = (sql: string) => (this.db.prepare(sql).get(range) as { n: number }).n;

    return {
      packages: count(
        `SELECT COUNT(*) AS n FROM known_packages
         WHERE seeded = 0 AND first_seen_at >= @start AND first_seen_at < @end`,
      ),
      newSponsors: count(
        "SELECT COUNT(*) AS n FROM announced_sponsors WHERE announced_at >= @start AND announced_at < @end",
      ),
    };
  }

  /* Durable state -------------------------------------------------------- */

  async getState(key: string): Promise<string | null> {
    const row = this.db.prepare("SELECT value FROM bot_state WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  async setState(key: string, value: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO bot_state (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, toEpoch(new Date()));
  }

  async deleteState(key: string): Promise<void> {
    this.db.prepare("DELETE FROM bot_state WHERE key = ?").run(key);
  }

  /* OAuth ---------------------------------------------------------------- */

  async createOAuthState(state: OAuthState): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO oauth_states (state, discord_user_id, created_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(state.state, state.discordUserId, toEpoch(state.createdAt), toEpoch(state.expiresAt));
  }

  async consumeOAuthState(state: string, now: Date = new Date()): Promise<OAuthState | null> {
    return this.db.transaction(() => {
      const row = this.db.prepare("SELECT * FROM oauth_states WHERE state = ?").get(state) as
        | OAuthStateRow
        | undefined;
      if (!row) return null;

      // Single-use regardless of expiry, so a leaked state cannot be replayed.
      this.db.prepare("DELETE FROM oauth_states WHERE state = ?").run(state);

      if (row.expires_at < toEpoch(now)) return null;

      return {
        state: row.state,
        discordUserId: row.discord_user_id,
        createdAt: fromEpoch(row.created_at),
        expiresAt: fromEpoch(row.expires_at),
      };
    })();
  }

  async pruneExpiredOAuthStates(now: Date = new Date()): Promise<number> {
    const result = this.db
      .prepare("DELETE FROM oauth_states WHERE expires_at < ?")
      .run(toEpoch(now));
    return result.changes;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
