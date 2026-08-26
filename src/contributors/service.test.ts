import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SqliteStore } from "../store/sqlite.js";
import type { ContributionRecord } from "../store/types.js";
import { buildProfile, milestoneReached, nextMilestone, recordMergedPullRequest } from "./service.js";

const record = (over: Partial<ContributionRecord>): ContributionRecord => ({
  githubUserId: 7,
  githubLogin: "alice",
  repository: "vale",
  mergedPrCount: 1,
  firstContributionAt: null,
  ...over,
});

describe("buildProfile", () => {
  it("unifies contributions across repositories into one profile", () => {
    const profile = buildProfile([
      record({ repository: "vale", mergedPrCount: 14 }),
      record({ repository: "vale-ls", mergedPrCount: 6 }),
      record({ repository: "vale-action", mergedPrCount: 2 }),
    ]);

    assert.equal(profile?.totalContributions, 22);
    assert.equal(profile?.repositories.length, 3);
  });

  it("reports the earliest first contribution as the start date", () => {
    const profile = buildProfile([
      record({ repository: "vale-ls", firstContributionAt: new Date("2025-09-01T00:00:00Z") }),
      record({ repository: "vale", firstContributionAt: new Date("2025-05-01T00:00:00Z") }),
    ]);

    assert.equal(profile?.contributorSince?.toISOString(), "2025-05-01T00:00:00.000Z");
  });

  it("omits repositories with no merged pull requests", () => {
    const profile = buildProfile([
      record({ repository: "vale", mergedPrCount: 3 }),
      record({ repository: "vale-ls", mergedPrCount: 0 }),
    ]);

    assert.deepEqual(
      profile?.repositories.map((r) => r.repository),
      ["vale"],
    );
    assert.equal(profile?.totalContributions, 3);
  });

  it("returns null for someone with no contributions", () => {
    assert.equal(buildProfile([]), null);
  });
});

describe("buildProfile: third-party repositories", () => {
  it("keeps third-party work out of the contribution total", () => {
    // Maintaining an ecosystem project is knowledge, not a contribution to
    // this project.
    const profile = buildProfile([
      record({ repository: "vale", mergedPrCount: 3 }),
      record({ repository: "redhat-documentation/vale-at-red-hat", mergedPrCount: 9 }),
    ]);

    assert.equal(profile?.totalContributions, 3);
    assert.deepEqual(
      profile?.repositories.map((r) => r.repository),
      ["vale"],
    );
    assert.deepEqual(
      profile?.externalRepositories.map((r) => r.repository),
      ["redhat-documentation/vale-at-red-hat"],
    );
  });

  it("does not let third-party work backdate contributor-since", () => {
    const profile = buildProfile([
      record({
        repository: "redhat-documentation/vale-at-red-hat",
        firstContributionAt: new Date("2024-01-01T00:00:00Z"),
      }),
      record({ repository: "vale", firstContributionAt: new Date("2025-05-01T00:00:00Z") }),
    ]);

    assert.equal(profile?.contributorSince?.toISOString(), "2025-05-01T00:00:00.000Z");
  });

  it("reports a zero total for somebody with only third-party work", () => {
    const profile = buildProfile([
      record({ repository: "redhat-documentation/vale-at-red-hat", mergedPrCount: 4 }),
    ]);

    assert.equal(profile?.totalContributions, 0);
    assert.equal(profile?.externalRepositories.length, 1);
  });
});

describe("milestoneReached", () => {
  it("reports the highest milestone reached", () => {
    assert.equal(milestoneReached(0), null);
    assert.equal(milestoneReached(1), 1);
    assert.equal(milestoneReached(9), 1);
    assert.equal(milestoneReached(10), 10);
    assert.equal(milestoneReached(24), 10);
    assert.equal(milestoneReached(100), 100);
    assert.equal(milestoneReached(500), 100);
  });
});

describe("nextMilestone", () => {
  it("points at the next milestone above the current total", () => {
    assert.equal(nextMilestone(0), 1);
    assert.equal(nextMilestone(1), 10);
    assert.equal(nextMilestone(9), 10);
    assert.equal(nextMilestone(10), 25);
    assert.equal(nextMilestone(24), 25);
    assert.equal(nextMilestone(50), 100);
  });

  it("returns null once the last milestone is passed", () => {
    // There is nothing above 100; the profile simply stops nudging.
    assert.equal(nextMilestone(100), null);
    assert.equal(nextMilestone(500), null);
  });

  it("never points at a milestone already reached", () => {
    for (const total of [0, 1, 5, 10, 25, 40, 99]) {
      const next = nextMilestone(total);
      if (next !== null) assert.ok(next > total, `${next} should be above ${total}`);
    }
  });
});

describe("recordMergedPullRequest", () => {
  it("flags the first contribution to the project", async () => {
    const store = SqliteStore.open(":memory:");
    const result = await recordMergedPullRequest(store, {
      repository: "vale",
      mergedAt: new Date("2025-05-01T00:00:00Z"),
      author: { id: 7, login: "alice" },
    });

    assert.deepEqual(result, { total: 1, isFirstContribution: true });
  });

  it("does not re-flag a first contribution in a different repository", async () => {
    const store = SqliteStore.open(":memory:");
    const author = { id: 7, login: "alice" };

    await recordMergedPullRequest(store, {
      repository: "vale",
      mergedAt: new Date("2025-05-01T00:00:00Z"),
      author,
    });
    const second = await recordMergedPullRequest(store, {
      repository: "vale-ls",
      mergedAt: new Date("2025-06-01T00:00:00Z"),
      author,
    });

    assert.deepEqual(second, { total: 2, isFirstContribution: false });
  });

  it("accumulates repeat contributions to one repository", async () => {
    const store = SqliteStore.open(":memory:");
    const author = { id: 7, login: "alice" };

    for (let i = 0; i < 3; i += 1) {
      await recordMergedPullRequest(store, {
        repository: "vale",
        mergedAt: new Date("2025-05-01T00:00:00Z"),
        author,
      });
    }

    const [row] = await store.listContributions(7);
    assert.equal(row?.mergedPrCount, 3);
  });
});
