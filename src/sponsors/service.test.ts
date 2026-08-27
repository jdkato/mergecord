import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SponsorshipRecord } from "../store/types.js";
import { parseConfig } from "../config/load.js";
import {
  aggregateSupporters,
  qualifiesForSponsorRole,
  selectSpotlight,
  sponsorLabel,
  summarizeSponsors,
} from "./service.js";

const record = (over: Partial<SponsorshipRecord>): SponsorshipRecord => ({
  provider: "github_sponsors",
  providerAccountId: "acct",
  githubLogin: "alice",
  handle: "alice",
  displayName: null,
  isPublic: true,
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

/** An Open Collective backer who has never published a GitHub profile. */
const openCollectiveOnly = (over: Partial<SponsorshipRecord> = {}) =>
  record({
    provider: "open_collective",
    providerAccountId: "oc-david",
    githubLogin: null,
    handle: "user-faec2777",
    displayName: "David O'Brien",
    monthlyAmountCents: 1_000,
    ...over,
  });

describe("summarizeSponsors", () => {
  it("names an Open Collective backer who has no GitHub account", () => {
    const summary = summarizeSponsors([openCollectiveOnly()]);

    assert.equal(summary.total, 1);
    assert.equal(summary.unnamed, 0);
    assert.equal(sponsorLabel(summary.named[0]!), "David O'Brien");
    assert.equal(summary.named[0]?.url, "https://opencollective.com/user-faec2777");
  });

  it("counts each platform, and the same person on both only once overall", () => {
    const summary = summarizeSponsors([
      record({ providerAccountId: "gh", monthlyAmountCents: 2_000 }),
      record({
        provider: "open_collective",
        providerAccountId: "oc",
        handle: "alice-oc",
        monthlyAmountCents: 500,
      }),
      openCollectiveOnly(),
    ]);

    assert.equal(summary.total, 2);
    assert.deepEqual(summary.byProvider, { githubSponsors: 1, openCollective: 2 });
    assert.equal(summary.named.length, 2);
    // Support is summed across platforms, so Alice leads.
    assert.equal(summary.named[0]?.monthlyAmountCents, 2_500);
    assert.deepEqual(summary.named[0]?.handles, ["alice", "alice-oc"]);
  });

  it("counts a private sponsor without naming them", () => {
    const summary = summarizeSponsors([
      record({ isPublic: false }),
      openCollectiveOnly({ providerAccountId: "oc-x", isPublic: false, handle: "incognito" }),
    ]);

    assert.equal(summary.total, 2);
    assert.equal(summary.unnamed, 2);
    assert.deepEqual(summary.named, []);
  });

  it("names someone who is public on one platform and private on the other", () => {
    const summary = summarizeSponsors([
      record({ providerAccountId: "gh", isPublic: false }),
      record({ provider: "open_collective", providerAccountId: "oc", displayName: "Alice" }),
    ]);

    assert.equal(summary.total, 1);
    assert.equal(summary.unnamed, 0);
    assert.equal(sponsorLabel(summary.named[0]!), "Alice");
  });

  it("prefers a GitHub profile for the link, and a real name for the label", () => {
    const summary = summarizeSponsors([
      openCollectiveOnly({ githubLogin: "gitbookio", handle: "gitbook", displayName: "GitBook" }),
    ]);

    assert.equal(sponsorLabel(summary.named[0]!), "GitBook");
    assert.equal(summary.named[0]?.url, "https://github.com/gitbookio");
  });

  it("ignores lapsed sponsorships", () => {
    assert.equal(summarizeSponsors([record({ active: false })]).total, 0);
  });

  it("falls back to a handle when a sponsor has no name of their own", () => {
    const summary = summarizeSponsors([record({ displayName: null })]);
    assert.equal(sponsorLabel(summary.named[0]!), "@alice");
  });
});

const configWith = (spotlight: string) =>
  parseConfig(`
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
${spotlight}
`);

describe("selectSpotlight", () => {
  const sponsors = summarizeSponsors([
    record({ githubLogin: "algolia", handle: "algolia", monthlyAmountCents: 25_000 }),
    record({
      provider: "open_collective",
      providerAccountId: "oc-mintlify",
      githubLogin: null,
      handle: "mintlify",
      displayName: "Mintlify",
      monthlyAmountCents: 2_000,
    }),
    record({ githubLogin: "napcs", handle: "napcs", monthlyAmountCents: 500 }),
  ]).named;

  it("is empty until a project asks for one", () => {
    assert.deepEqual(selectSpotlight(configWith(""), sponsors), []);
  });

  it("spotlights everyone at or above the threshold", () => {
    const entries = selectSpotlight(
      configWith("sponsors:\n  spotlight:\n    minimum_monthly: 20"),
      sponsors,
    );

    assert.deepEqual(
      entries.map((entry) => sponsorLabel(entry.sponsor)),
      ["@algolia", "Mintlify"],
    );
    assert.deepEqual(entries.map((entry) => entry.note), [null, null]);
  });

  it("puts a sponsor with a note first, whatever they give", () => {
    const entries = selectSpotlight(
      configWith(
        "sponsors:\n  spotlight:\n    minimum_monthly: 20\n    notes:\n" +
          "      napcs: Runs Vale across every guide",
      ),
      sponsors,
    );

    assert.deepEqual(
      entries.map((entry) => sponsorLabel(entry.sponsor)),
      ["@napcs", "@algolia", "Mintlify"],
    );
    assert.equal(entries[0]?.note, "Runs Vale across every guide");
  });

  it("matches a note against an Open Collective slug too", () => {
    const entries = selectSpotlight(
      configWith("sponsors:\n  spotlight:\n    notes:\n      Mintlify: Ships Vale as a CI check"),
      sponsors,
    );

    assert.deepEqual(
      entries.map((entry) => sponsorLabel(entry.sponsor)),
      ["Mintlify"],
    );
  });

  it("never renders more than the configured limit", () => {
    const entries = selectSpotlight(
      configWith("sponsors:\n  spotlight:\n    minimum_monthly: 1\n    limit: 2"),
      sponsors,
    );

    assert.equal(entries.length, 2);
  });
});

describe("selectSpotlight: standalone notes", () => {
  it("renders a note whose sponsor has no active subscription", () => {
    const entries = selectSpotlight(
      configWith(
        "sponsors:\n  spotlight:\n    notes:\n" +
          "      promptless:\n" +
          "        note: Runs Vale on every doc its agents write\n" +
          "        name: Promptless\n" +
          "        url: https://vale.sh/sponsors/promptless",
      ),
      [],
    );

    assert.equal(entries.length, 1);
    assert.equal(sponsorLabel(entries[0]!.sponsor), "Promptless");
    assert.equal(entries[0]?.sponsor.url, "https://vale.sh/sponsors/promptless");
    assert.equal(entries[0]?.note, "Runs Vale on every doc its agents write");
  });

  it("does not duplicate a note that matched an active sponsor", () => {
    const sponsors = summarizeSponsors([
      record({
        provider: "open_collective",
        providerAccountId: "oc-mintlify",
        githubLogin: null,
        handle: "mintlifydocs",
        displayName: "Mintlify",
        monthlyAmountCents: 2_000,
      }),
    ]).named;

    const entries = selectSpotlight(
      configWith("sponsors:\n  spotlight:\n    notes:\n      mintlifydocs: Ships Vale as a CI check"),
      sponsors,
    );

    assert.equal(entries.length, 1);
    assert.equal(sponsorLabel(entries[0]!.sponsor), "Mintlify");
  });
});
