import assert from "node:assert/strict";
import BetterSqlite3 from "better-sqlite3";
import { describe, it } from "node:test";

import { MIGRATIONS, migrate } from "./migrations.js";

/** Applies only the first `count` migrations, simulating an older database. */
function openAtVersion(count: number): BetterSqlite3.Database {
  const db = new BetterSqlite3(":memory:");
  for (let version = 0; version < count; version += 1) {
    db.exec(MIGRATIONS[version]!);
    db.pragma(`user_version = ${version + 1}`);
  }
  return db;
}

const version = (db: BetterSqlite3.Database) => db.pragma("user_version", { simple: true }) as number;

const tables = (db: BetterSqlite3.Database): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((row) => row.name)
    .sort();

describe("migrations", () => {
  it("brings a brand new database to the latest version", () => {
    const db = new BetterSqlite3(":memory:");
    const applied = migrate(db);

    assert.equal(applied, MIGRATIONS.length);
    assert.equal(version(db), MIGRATIONS.length);
  });

  it("is a no-op on an already-current database", () => {
    const db = new BetterSqlite3(":memory:");
    migrate(db);

    assert.equal(migrate(db), 0);
    assert.equal(version(db), MIGRATIONS.length);
  });

  it("upgrades a database created before the latest migration", () => {
    const db = openAtVersion(1);
    assert.ok(!tables(db).includes("bot_state"));

    const applied = migrate(db);

    assert.equal(applied, MIGRATIONS.length - 1);
    assert.equal(version(db), MIGRATIONS.length);
    assert.ok(tables(db).includes("bot_state"));
  });

  it("preserves existing rows across an upgrade", () => {
    const db = openAtVersion(1);
    db.prepare(
      "INSERT INTO identity_links (discord_user_id, github_user_id, github_login, linked_at) VALUES (?, ?, ?, ?)",
    ).run("d1", 7, "alice", Date.now());

    migrate(db);

    const row = db.prepare("SELECT github_login FROM identity_links WHERE discord_user_id = ?").get("d1") as
      | { github_login: string }
      | undefined;
    assert.equal(row?.github_login, "alice");
  });

  it("does not name a sponsor whose privacy was never recorded", () => {
    // Before the sponsorship columns existed there was no way to know whether
    // a sponsorship was public, so an upgraded row must not be named until the
    // next sync says it may be.
    const db = openAtVersion(9);
    db.prepare(
      `INSERT INTO sponsorships
         (provider, provider_account_id, github_login, monthly_amount_cents, active, updated_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
    ).run("github_sponsors", "acct", "alice", 500, Date.now());

    migrate(db);

    const row = db.prepare("SELECT handle, is_public FROM sponsorships").get() as {
      handle: string | null;
      is_public: number;
    };
    assert.equal(row.is_public, 0);
    // The login was always a usable handle, so it carries across.
    assert.equal(row.handle, "alice");
  });

  it("creates the same schema whether upgrading or starting fresh", () => {
    const upgraded = openAtVersion(1);
    migrate(upgraded);

    const fresh = new BetterSqlite3(":memory:");
    migrate(fresh);

    assert.deepEqual(tables(upgraded), tables(fresh));
  });
});
