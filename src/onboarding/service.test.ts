import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ContributorProfile } from "../contributors/service.js";
import type { IssueSummary } from "../github/client.js";
import type { IdentityLink } from "../store/types.js";
import { chooseIssues, isRecentJoin, stageFor } from "./service.js";

const link: IdentityLink = {
  discordUserId: "d1",
  githubUserId: 7,
  githubLogin: "alice",
  linkedAt: new Date(),
};

const profile = (total: number): ContributorProfile => ({
  githubUserId: 7,
  githubLogin: "alice",
  repositories: total > 0 ? [{ repository: "vale", mergedPrCount: total }] : [],
  totalContributions: total,
  contributorSince: null,
});

const issue = (number: number): IssueSummary => ({
  repository: "vale",
  number,
  title: `Issue ${number}`,
  htmlUrl: `https://github.com/vale-cli/vale/issues/${number}`,
  labels: [],
  createdAt: new Date(),
  comments: 0,
});

describe("stageFor", () => {
  it("treats someone with no link as unlinked, whatever else is known", () => {
    assert.deepEqual(stageFor(null, profile(10)), { kind: "unlinked" });
  });

  it("treats a linked account with no contributions as a newcomer", () => {
    assert.deepEqual(stageFor(link, null), { kind: "newcomer", githubLogin: "alice" });
    assert.deepEqual(stageFor(link, profile(0)), { kind: "newcomer", githubLogin: "alice" });
  });

  it("recognizes an existing contributor", () => {
    assert.deepEqual(stageFor(link, profile(22)), {
      kind: "contributor",
      githubLogin: "alice",
      total: 22,
    });
  });
});

describe("chooseIssues", () => {
  it("prefers the earlier label when both have issues", () => {
    // Labels are configured most-welcoming first.
    const chosen = chooseIssues([
      { label: "good first issue", issues: [issue(1)] },
      { label: "help wanted", issues: [issue(2)] },
    ]);

    assert.equal(chosen?.label, "good first issue");
  });

  it("falls through to a later label when earlier ones are empty", () => {
    const chosen = chooseIssues([
      { label: "good first issue", issues: [] },
      { label: "help wanted", issues: [issue(2)] },
    ]);

    assert.equal(chosen?.label, "help wanted");
  });

  it("caps the number suggested", () => {
    const many = Array.from({ length: 20 }, (_, i) => issue(i));
    assert.equal(chooseIssues([{ label: "good first issue", issues: many }], 3)?.issues.length, 3);
  });

  it("returns null when nothing is open anywhere", () => {
    assert.equal(chooseIssues([{ label: "a", issues: [] }]), null);
    assert.equal(chooseIssues([]), null);
  });
});

describe("isRecentJoin", () => {
  const now = new Date("2026-08-26T12:00:00Z");

  it("greets someone who just arrived", () => {
    assert.equal(isRecentJoin(new Date("2026-08-26T11:59:00Z"), now), true);
  });

  it("does not greet a replayed event for an old member", () => {
    // Discord replays member events on reconnect.
    assert.equal(isRecentJoin(new Date("2026-01-01T00:00:00Z"), now), false);
  });

  it("ignores a member with no known join date", () => {
    assert.equal(isRecentJoin(null, now), false);
  });

  it("ignores a join time in the future", () => {
    assert.equal(isRecentJoin(new Date("2026-08-26T12:05:00Z"), now), false);
  });
});
