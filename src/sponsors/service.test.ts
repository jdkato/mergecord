import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SponsorshipRecord } from "../store/types.js";
import { aggregateSupporters, qualifiesForSponsorRole } from "./service.js";

const record = (over: Partial<SponsorshipRecord>): SponsorshipRecord => ({
  provider: "github_sponsors",
  providerAccountId: "acct",
  githubLogin: "alice",
  monthlyAmountCents: 500,
  active: true,
  updatedAt: new Date(),
  ...over,
});

describe("aggregateSupporters", () => {
  it("sums support across providers so splitting is not penalised", () => {
    const supporters = aggregateSupporters([
      record({ provider: "github_sponsors", providerAccountId: "gh", monthlyAmountCents: 5_000 }),
      record({ provider: "open_collective", providerAccountId: "oc", monthlyAmountCents: 5_000 }),
    ]);

    const alice = supporters.get("alice");
    assert.equal(alice?.monthlyAmountCents, 10_000);
    assert.deepEqual(alice?.providers, ["github_sponsors", "open_collective"]);
  });

  it("matches the same person across providers case-insensitively", () => {
    const supporters = aggregateSupporters([
      record({ githubLogin: "Alice", providerAccountId: "gh" }),
      record({ githubLogin: "alice", providerAccountId: "oc", provider: "open_collective" }),
    ]);

    assert.equal(supporters.size, 1);
    assert.equal(supporters.get("alice")?.monthlyAmountCents, 1_000);
  });

  it("excludes inactive sponsorships", () => {
    const supporters = aggregateSupporters([record({ active: false })]);
    assert.equal(supporters.size, 0);
  });

  it("excludes sponsorships that cannot be matched to a GitHub account", () => {
    const supporters = aggregateSupporters([record({ githubLogin: null })]);
    assert.equal(supporters.size, 0);
  });

  it("does not list the same provider twice", () => {
    const supporters = aggregateSupporters([
      record({ providerAccountId: "a", monthlyAmountCents: 100 }),
      record({ providerAccountId: "b", monthlyAmountCents: 200 }),
    ]);

    assert.deepEqual(supporters.get("alice")?.providers, ["github_sponsors"]);
    assert.equal(supporters.get("alice")?.monthlyAmountCents, 300);
  });
});

describe("qualifiesForSponsorRole", () => {
  const status = { githubLogin: "alice", monthlyAmountCents: 5_000, providers: ["github_sponsors" as const] };

  it("grants any-amount sponsor roles to an active supporter", () => {
    assert.equal(
      qualifiesForSponsorRole(status, {
        kind: "sponsor",
        providers: ["github_sponsors", "open_collective"],
        minimumMonthlyCents: 0,
      }),
      true,
    );
  });

  it("applies the tier threshold", () => {
    const gold = {
      kind: "sponsor" as const,
      providers: ["github_sponsors" as const],
      minimumMonthlyCents: 10_000,
    };

    assert.equal(qualifiesForSponsorRole(status, gold), false);
    assert.equal(qualifiesForSponsorRole({ ...status, monthlyAmountCents: 10_000 }, gold), true);
    assert.equal(qualifiesForSponsorRole({ ...status, monthlyAmountCents: 12_000 }, gold), true);
  });

  it("reaches a tier through combined cross-provider support", () => {
    const combined = {
      githubLogin: "alice",
      monthlyAmountCents: 10_000,
      providers: ["github_sponsors" as const, "open_collective" as const],
    };

    assert.equal(
      qualifiesForSponsorRole(combined, {
        kind: "sponsor",
        providers: ["github_sponsors", "open_collective"],
        minimumMonthlyCents: 10_000,
      }),
      true,
    );
  });

  it("rejects support given only through a provider the role does not accept", () => {
    assert.equal(
      qualifiesForSponsorRole(status, {
        kind: "sponsor",
        providers: ["open_collective"],
        minimumMonthlyCents: 0,
      }),
      false,
    );
  });

  it("rejects someone with no sponsorship at all", () => {
    assert.equal(
      qualifiesForSponsorRole(undefined, {
        kind: "sponsor",
        providers: ["github_sponsors"],
        minimumMonthlyCents: 0,
      }),
      false,
    );
  });
});
