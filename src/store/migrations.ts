import type { Database } from "better-sqlite3";

/**
 * Forward-only migrations, applied in order and tracked by `user_version`.
 * Each entry is applied inside a transaction.
 */
export const MIGRATIONS: string[] = [
  // 1 — initial schema
  `
  CREATE TABLE identity_links (
    discord_user_id TEXT PRIMARY KEY,
    github_user_id  INTEGER NOT NULL UNIQUE,
    github_login    TEXT NOT NULL,
    linked_at       INTEGER NOT NULL
  );
  CREATE INDEX idx_identity_links_login ON identity_links (github_login COLLATE NOCASE);

  CREATE TABLE sponsorships (
    provider             TEXT NOT NULL,
    provider_account_id  TEXT NOT NULL,
    github_login         TEXT,
    monthly_amount_cents INTEGER NOT NULL DEFAULT 0,
    active               INTEGER NOT NULL DEFAULT 1,
    updated_at           INTEGER NOT NULL,
    PRIMARY KEY (provider, provider_account_id)
  );
  CREATE INDEX idx_sponsorships_login ON sponsorships (github_login COLLATE NOCASE);
  CREATE INDEX idx_sponsorships_active ON sponsorships (active);

  CREATE TABLE contributions (
    github_user_id        INTEGER NOT NULL,
    repository            TEXT NOT NULL,
    github_login          TEXT NOT NULL,
    merged_pr_count       INTEGER NOT NULL DEFAULT 0,
    first_contribution_at INTEGER,
    PRIMARY KEY (github_user_id, repository)
  );

  CREATE TABLE granted_roles (
    discord_user_id TEXT NOT NULL,
    role_key        TEXT NOT NULL,
    granted_at      INTEGER NOT NULL,
    PRIMARY KEY (discord_user_id, role_key)
  );

  CREATE TABLE manual_grants (
    discord_user_id TEXT NOT NULL,
    role_key        TEXT NOT NULL,
    granted_by      TEXT NOT NULL,
    reason          TEXT,
    granted_at      INTEGER NOT NULL,
    PRIMARY KEY (discord_user_id, role_key)
  );

  CREATE TABLE announced_milestones (
    github_user_id INTEGER NOT NULL,
    milestone      INTEGER NOT NULL,
    announced_at   INTEGER NOT NULL,
    PRIMARY KEY (github_user_id, milestone)
  );

  CREATE TABLE recorded_pull_requests (
    repository  TEXT NOT NULL,
    number      INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (repository, number)
  );

  CREATE TABLE announced_releases (
    repository   TEXT NOT NULL,
    release_id   INTEGER NOT NULL,
    announced_at INTEGER NOT NULL,
    PRIMARY KEY (repository, release_id)
  );

  CREATE TABLE oauth_states (
    state           TEXT PRIMARY KEY,
    discord_user_id TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    expires_at      INTEGER NOT NULL
  );
  `,

  // 2 — durable key/value state, used by the persistent dashboard to remember
  // which message it owns across restarts.
  `
  CREATE TABLE bot_state (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,

  // 3 — feed announcement claims, so a redelivered sponsorship webhook cannot
  // welcome the same sponsor twice.
  `
  CREATE TABLE announced_sponsors (
    provider            TEXT NOT NULL,
    provider_account_id TEXT NOT NULL,
    announced_at        INTEGER NOT NULL,
    PRIMARY KEY (provider, provider_account_id)
  );
  `,

  // 4 — Discord messages promoted to GitHub issues, so one message cannot
  // quietly become two issues.
  `
  CREATE TABLE escalated_messages (
    discord_message_id TEXT PRIMARY KEY,
    repository         TEXT NOT NULL,
    issue_number       INTEGER NOT NULL,
    issue_url          TEXT NOT NULL,
    escalated_by       TEXT NOT NULL,
    escalated_at       INTEGER NOT NULL
  );
  `,

  // 5 — packages seen in the project's registry, so newly listed ones can be
  // announced exactly once and owners can be recognized.
  `
  CREATE TABLE known_packages (
    name          TEXT PRIMARY KEY,
    owner         TEXT,
    repository    TEXT,
    first_seen_at INTEGER NOT NULL
  );
  CREATE INDEX idx_known_packages_owner ON known_packages (owner COLLATE NOCASE);
  `,

  // 6 — project events already published to Discord, so a scheduled event is
  // created once and can be found again to update or cancel.
  `
  CREATE TABLE scheduled_events (
    event_key         TEXT PRIMARY KEY,
    discord_event_id  TEXT NOT NULL,
    starts_at         INTEGER NOT NULL,
    created_at        INTEGER NOT NULL
  );
  `,

  // 7 — showcase posts promoted to the adopters list, so one post cannot open
  // two pull requests.
  `
  CREATE TABLE promoted_messages (
    discord_message_id TEXT PRIMARY KEY,
    pull_request_url   TEXT NOT NULL,
    pull_request_number INTEGER NOT NULL,
    promoted_by        TEXT NOT NULL,
    promoted_at        INTEGER NOT NULL
  );
  `,

  // 8 — answers folded into the documentation FAQ, so one message cannot open
  // two pull requests against the same document.
  `
  CREATE TABLE faq_promotions (
    discord_message_id  TEXT PRIMARY KEY,
    question            TEXT NOT NULL,
    pull_request_url    TEXT NOT NULL,
    pull_request_number INTEGER NOT NULL,
    promoted_by         TEXT NOT NULL,
    promoted_at         INTEGER NOT NULL
  );
  `,

  // 9 — repositories seen carrying the configured discovery topic, so a newly
  // tagged style is announced once rather than on every sweep.
  `
  CREATE TABLE known_style_repos (
    full_name     TEXT PRIMARY KEY,
    first_seen_at INTEGER NOT NULL
  );
  `,

  // 10 — enough about a sponsor to name them. Existing rows default to not
  // public: privacy was not stored before, so assuming public would name a
  // private sponsor. The sponsor sync runs at startup and rewrites every row
  // from the provider, which restores the public ones within moments.
  `
  ALTER TABLE sponsorships ADD COLUMN handle       TEXT;
  ALTER TABLE sponsorships ADD COLUMN display_name TEXT;
  ALTER TABLE sponsorships ADD COLUMN is_public    INTEGER NOT NULL DEFAULT 0;
  UPDATE sponsorships SET handle = github_login WHERE github_login IS NOT NULL;
  `,

  // 11 — where an escalated message lives, so the loop can close: when the
  // issue it became is resolved, the answer lands back in the conversation
  // that raised it. Old rows stay null and are simply never replied to.
  `
  ALTER TABLE escalated_messages ADD COLUMN channel_id TEXT;
  `,

  // 12 — which package rows were claimed by the silent first sweep rather
  // than genuinely listed since. Without it a monthly recap counts the whole
  // registry as new in the month the bot was installed. Existing rows are
  // marked seeded: whatever they were, they are not news now.
  `
  ALTER TABLE known_packages ADD COLUMN seeded INTEGER NOT NULL DEFAULT 0;
  UPDATE known_packages SET seeded = 1;
  `,

  // 13 — blog posts already seen in the feed, so a new one is announced once.
  `
  CREATE TABLE known_blog_posts (
    guid          TEXT PRIMARY KEY,
    first_seen_at INTEGER NOT NULL
  );
  `,
];

export function migrate(db: Database): number {
  const current = db.pragma("user_version", { simple: true }) as number;
  let applied = 0;

  for (let version = current; version < MIGRATIONS.length; version += 1) {
    const sql = MIGRATIONS[version]!;
    const run = db.transaction(() => {
      db.exec(sql);
      // Interpolated because PRAGMA does not accept bound parameters; the value
      // is a loop index, never user input.
      db.pragma(`user_version = ${version + 1}`);
    });
    run();
    applied += 1;
  }

  return applied;
}
