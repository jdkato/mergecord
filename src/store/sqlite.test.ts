import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { SqliteStore } from "./sqlite.js";

let store: SqliteStore;

beforeEach(() => {
  store = SqliteStore.open(":memory:");
});

describe("identity links", () => {
  it("round-trips a link by Discord ID, GitHub ID, and login", async () => {
    await store.linkIdentity({ discordUserId: "d1", githubUserId: 7, githubLogin: "alice" });

    const byDiscord = await store.getLinkByDiscordId("d1");
    assert.equal(byDiscord?.githubUserId, 7);
    assert.equal((await store.getLinkByGithubId(7))?.discordUserId, "d1");
    assert.equal((await store.getLinkByGithubLogin("ALICE"))?.discordUserId, "d1");
  });

  it("lets a Discord user re-link to a different GitHub account", async () => {
    await store.linkIdentity({ discordUserId: "d1", githubUserId: 7, githubLogin: "alice" });
    await store.linkIdentity({ discordUserId: "d1", githubUserId: 9, githubLogin: "alice-work" });

    assert.equal((await store.getLinkByDiscordId("d1"))?.githubUserId, 9);
    assert.equal(await store.getLinkByGithubId(7), null);
    assert.equal((await store.listLinks()).length, 1);
  });

  it("moves a GitHub account when a second Discord user claims it", async () => {
    await store.linkIdentity({ discordUserId: "d1", githubUserId: 7, githubLogin: "alice" });
    await store.linkIdentity({ discordUserId: "d2", githubUserId: 7, githubLogin: "alice" });

    assert.equal(await store.getLinkByDiscordId("d1"), null);
    assert.equal((await store.getLinkByGithubId(7))?.discordUserId, "d2");
  });

  it("reports whether an unlink removed anything", async () => {
    await store.linkIdentity({ discordUserId: "d1", githubUserId: 7, githubLogin: "alice" });
    assert.equal(await store.unlinkDiscordUser("d1"), true);
    assert.equal(await store.unlinkDiscordUser("d1"), false);
  });
});

describe("sponsorships", () => {
  const record = (id: string, cents: number, login: string | null = null) => ({
    provider: "github_sponsors" as const,
    providerAccountId: id,
    githubLogin: login,
    handle: login,
    displayName: null,
    isPublic: true,
    monthlyAmountCents: cents,
    active: true,
  });

  it("deactivates sponsorships missing from a fresh snapshot", async () => {
    await store.replaceSponsorships("github_sponsors", [record("a", 500), record("b", 1000)]);
    assert.equal((await store.listActiveSponsorships()).length, 2);

    await store.replaceSponsorships("github_sponsors", [record("a", 500)]);
    const active = await store.listActiveSponsorships();
    assert.deepEqual(
      active.map((s) => s.providerAccountId),
      ["a"],
    );
  });

  it("leaves other providers untouched when replacing one", async () => {
    await store.replaceSponsorships("github_sponsors", [record("a", 500)]);
    await store.replaceSponsorships("open_collective", [
      { ...record("oc1", 800), provider: "open_collective" as const },
    ]);
    await store.replaceSponsorships("github_sponsors", []);

    const active = await store.listActiveSponsorships();
    assert.deepEqual(
      active.map((s) => s.provider),
      ["open_collective"],
    );
  });

  it("counts someone sponsoring through both providers once", async () => {
    await store.replaceSponsorships("github_sponsors", [record("a", 500, "alice")]);
    await store.replaceSponsorships("open_collective", [
      { ...record("oc1", 800, "alice"), provider: "open_collective" as const },
    ]);

    assert.equal(await store.countActiveSponsors(), 1);
  });

  it("counts anonymous sponsorships separately", async () => {
    await store.replaceSponsorships("github_sponsors", [record("a", 500), record("b", 500)]);
    assert.equal(await store.countActiveSponsors(), 2);
  });

  it("keeps the details a backer can be named by", async () => {
    await store.replaceSponsorships("open_collective", [
      {
        ...record("oc1", 1_000),
        provider: "open_collective" as const,
        handle: "user-faec2777",
        displayName: "David O'Brien",
      },
    ]);

    const [stored] = await store.listActiveSponsorships();
    assert.equal(stored?.handle, "user-faec2777");
    assert.equal(stored?.displayName, "David O'Brien");
    assert.equal(stored?.isPublic, true);
  });

  it("remembers that a sponsorship is private", async () => {
    await store.replaceSponsorships("github_sponsors", [
      { ...record("a", 500, "alice"), isPublic: false },
    ]);

    const [stored] = await store.listActiveSponsorships();
    assert.equal(stored?.isPublic, false);
    // Private or not, they are still supporting the project.
    assert.equal(await store.countActiveSponsors(), 1);
  });
});

describe("contributions", () => {
  it("keeps the earliest first-contribution date across upserts", async () => {
    const early = new Date("2025-05-01T00:00:00Z");
    const late = new Date("2025-09-01T00:00:00Z");

    await store.upsertContribution({
      githubUserId: 7,
      githubLogin: "alice",
      repository: "vale",
      mergedPrCount: 3,
      firstContributionAt: late,
    });
    await store.upsertContribution({
      githubUserId: 7,
      githubLogin: "alice",
      repository: "vale",
      mergedPrCount: 5,
      firstContributionAt: early,
    });

    const [row] = await store.listContributions(7);
    assert.equal(row?.mergedPrCount, 5);
    assert.equal(row?.firstContributionAt?.toISOString(), early.toISOString());
  });

  it("tracks repositories independently for one contributor", async () => {
    for (const [repo, count] of [
      ["vale", 14],
      ["vale-ls", 6],
    ] as const) {
      await store.upsertContribution({
        githubUserId: 7,
        githubLogin: "alice",
        repository: repo,
        mergedPrCount: count,
        firstContributionAt: null,
      });
    }

    const rows = await store.listContributions(7);
    assert.deepEqual(
      rows.map((r) => [r.repository, r.mergedPrCount]),
      [
        ["vale", 14],
        ["vale-ls", 6],
      ],
    );
    assert.equal(await store.countContributors(), 1);
  });

  it("does not count somebody known only from a third-party repository", async () => {
    await store.upsertContribution({
      githubUserId: 9,
      githubLogin: "bob",
      repository: "redhat-documentation/vale-at-red-hat",
      mergedPrCount: 5,
      firstContributionAt: null,
    });

    assert.equal(await store.countContributors(), 0);
  });
});

describe("scheduled events", () => {
  const start = new Date("2026-09-01T10:00:00Z");

  it("round-trips a published event", async () => {
    await store.recordScheduledEvent("key", "discord-1", start);

    const stored = await store.getScheduledEvent("key");
    assert.equal(stored?.discordEventId, "discord-1");
    assert.equal(stored?.startsAt.toISOString(), start.toISOString());
  });

  it("updates the start time when an event is rescheduled", async () => {
    const moved = new Date("2026-09-02T10:00:00Z");
    await store.recordScheduledEvent("key", "discord-1", start);
    await store.recordScheduledEvent("key", "discord-1", moved);

    assert.equal((await store.getScheduledEvent("key"))?.startsAt.toISOString(), moved.toISOString());
  });

  it("forgets an event so a replacement can be created", async () => {
    await store.recordScheduledEvent("key", "discord-1", start);
    await store.forgetScheduledEvent("key");

    assert.equal(await store.getScheduledEvent("key"), null);
  });

  it("returns null for an event never published", async () => {
    assert.equal(await store.getScheduledEvent("unknown"), null);
  });
});

describe("style discovery", () => {
  it("reports a topic repository as new exactly once", async () => {
    assert.equal(await store.markStyleRepoSeen("acme/vale-style"), true);
    assert.equal(await store.markStyleRepoSeen("acme/vale-style"), false);
    assert.equal(await store.markStyleRepoSeen("other/style"), true);
  });
});

describe("blog posts", () => {
  it("reports a post as new exactly once, until it is forgotten", async () => {
    assert.equal(await store.markBlogPostSeen("https://vale.sh/blog/voices"), true);
    assert.equal(await store.markBlogPostSeen("https://vale.sh/blog/voices"), false);

    await store.forgetBlogPost("https://vale.sh/blog/voices");
    assert.equal(await store.markBlogPostSeen("https://vale.sh/blog/voices"), true);
  });
});

describe("known packages", () => {
  const pkg = (name: string, owner: string | null = "alice") => ({
    name,
    owner,
    repository: owner ? `${owner}/${name}` : null,
  });

  it("reports a package as new exactly once", async () => {
    assert.equal(await store.markPackageSeen(pkg("Google")), true);
    assert.equal(await store.markPackageSeen(pkg("Google")), false);
  });

  it("refreshes ownership when a package changes hands", async () => {
    await store.markPackageSeen(pkg("Google", "alice"));
    await store.markPackageSeen(pkg("Google", "bob"));

    assert.equal(await store.countPackagesByOwner("alice"), 0);
    assert.equal(await store.countPackagesByOwner("bob"), 1);
  });

  it("counts packages per owner, case-insensitively", async () => {
    await store.markPackageSeen(pkg("AsciiDoc", "redhat-documentation"));
    await store.markPackageSeen(pkg("RedHat", "redhat-documentation"));

    assert.equal(await store.countPackagesByOwner("REDHAT-Documentation"), 2);
  });

  it("counts nothing for an owner with no packages", async () => {
    assert.equal(await store.countPackagesByOwner("nobody"), 0);
  });

  it("tolerates a package with no determinable owner", async () => {
    assert.equal(await store.markPackageSeen(pkg("Orphan", null)), true);
    assert.equal(await store.countPackagesByOwner("alice"), 0);
  });
});

describe("recap counts", () => {
  const window = { start: new Date(Date.now() - 86_400_000), end: new Date(Date.now() + 86_400_000) };

  it("counts a package listed since the registry was first read", async () => {
    await store.markPackageSeen({ name: "New", owner: "alice", repository: "alice/New" });

    const counts = await store.recapCounts(window.start, window.end);
    assert.equal(counts.packages, 1);
  });

  it("does not count a registry the first sweep merely claimed", async () => {
    // Every package a project already had would otherwise read as a month's
    // worth of new ones, in whichever month the bot was installed.
    await store.markPackageSeen({ name: "Old", owner: "alice", repository: "alice/Old", seeded: true });

    const counts = await store.recapCounts(window.start, window.end);
    assert.equal(counts.packages, 0);
  });

  it("counts sponsors welcomed in the window, and none outside it", async () => {
    await store.markSponsorAnnounced("github_sponsors", "acct-1");

    assert.equal((await store.recapCounts(window.start, window.end)).newSponsors, 1);
    assert.equal(
      (await store.recapCounts(new Date(0), new Date(Date.now() - 86_400_000))).newSponsors,
      0,
    );
  });
});

describe("announcement claims", () => {
  it("only lets one caller claim a milestone", async () => {
    assert.equal(await store.markMilestoneAnnounced(7, 10), true);
    assert.equal(await store.markMilestoneAnnounced(7, 10), false);
    assert.equal(await store.markMilestoneAnnounced(7, 25), true);
  });

  it("only lets one caller claim a release", async () => {
    assert.equal(await store.markReleaseAnnounced("vale", 1), true);
    assert.equal(await store.markReleaseAnnounced("vale", 1), false);
    assert.equal(await store.markReleaseAnnounced("vale-ls", 1), true);
  });

  it("makes a released claim available again", async () => {
    await store.markReleaseAnnounced("vale", 1);
    await store.unmarkReleaseAnnounced("vale", 1);

    // A failed announcement must be retryable rather than silently lost.
    assert.equal(await store.markReleaseAnnounced("vale", 1), true);
  });

  it("reports whether any release has been announced", async () => {
    assert.equal(await store.hasAnnouncedReleases(), false);
    await store.markReleaseAnnounced("vale", 1);
    assert.equal(await store.hasAnnouncedReleases(), true);
  });

  it("welcomes a sponsor only once", async () => {
    assert.equal(await store.markSponsorAnnounced("github_sponsors", "acct"), true);
    assert.equal(await store.markSponsorAnnounced("github_sponsors", "acct"), false);
    // The same account ID under a different provider is a different sponsor.
    assert.equal(await store.markSponsorAnnounced("open_collective", "acct"), true);
  });

  it("counts a merged pull request only once across redeliveries", async () => {
    assert.equal(await store.markPullRequestRecorded("vale", 742), true);
    assert.equal(await store.markPullRequestRecorded("vale", 742), false);
    // The same number in a different repository is a different pull request.
    assert.equal(await store.markPullRequestRecorded("vale-ls", 742), true);
  });
});

describe("oauth states", () => {
  const state = (value: string, expiresAt: Date) => ({
    state: value,
    discordUserId: "d1",
    createdAt: new Date("2025-01-01T00:00:00Z"),
    expiresAt,
  });

  it("consumes a state exactly once", async () => {
    await store.createOAuthState(state("abc", new Date("2999-01-01T00:00:00Z")));

    assert.equal((await store.consumeOAuthState("abc"))?.discordUserId, "d1");
    assert.equal(await store.consumeOAuthState("abc"), null);
  });

  it("rejects an expired state and still consumes it", async () => {
    const expiry = new Date("2025-01-01T00:10:00Z");
    await store.createOAuthState(state("old", expiry));

    const after = new Date("2025-01-01T00:11:00Z");
    assert.equal(await store.consumeOAuthState("old", after), null);
    assert.equal(await store.consumeOAuthState("old", new Date("2025-01-01T00:05:00Z")), null);
  });

  it("prunes only expired states", async () => {
    await store.createOAuthState(state("old", new Date("2025-01-01T00:10:00Z")));
    await store.createOAuthState(state("new", new Date("2999-01-01T00:00:00Z")));

    assert.equal(await store.pruneExpiredOAuthStates(new Date("2025-06-01T00:00:00Z")), 1);
    assert.notEqual(await store.consumeOAuthState("new"), null);
  });
});

describe("role bookkeeping", () => {
  it("records and removes granted roles idempotently", async () => {
    await store.recordGrantedRole("d1", "contributor");
    await store.recordGrantedRole("d1", "contributor");
    await store.recordGrantedRole("d1", "sponsor");

    assert.deepEqual((await store.listGrantedRoles("d1")).sort(), ["contributor", "sponsor"]);

    await store.removeGrantedRole("d1", "sponsor");
    assert.deepEqual(await store.listGrantedRoles("d1"), ["contributor"]);
  });

  it("stores manual grants with attribution", async () => {
    await store.addManualGrant({
      discordUserId: "d1",
      roleKey: "contributor",
      grantedBy: "maintainer-1",
      reason: "docs and triage",
    });

    const [grant] = await store.listManualGrants("d1");
    assert.equal(grant?.grantedBy, "maintainer-1");
    assert.equal(grant?.reason, "docs and triage");
    assert.equal(await store.removeManualGrant("d1", "contributor"), true);
    assert.equal(await store.removeManualGrant("d1", "contributor"), false);
  });
});
