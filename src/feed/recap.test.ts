import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BotContext } from "../discord/context.js";
import { gatherRecap, monthOf, previousMonthBounds } from "./recap.js";

describe("monthOf", () => {
  it("names the UTC month", () => {
    assert.equal(monthOf(new Date("2026-08-27T23:59:00Z")), "2026-08");
    assert.equal(monthOf(new Date("2026-01-01T00:00:00Z")), "2026-01");
  });
});

describe("previousMonthBounds", () => {
  it("spans exactly the month before, crossing years when needed", () => {
    const { start, end, label } = previousMonthBounds(new Date("2026-01-15T10:00:00Z"));
    assert.equal(start.toISOString(), "2025-12-01T00:00:00.000Z");
    assert.equal(end.toISOString(), "2026-01-01T00:00:00.000Z");
    assert.equal(label, "December 2025");
  });
});

describe("gatherRecap", () => {
  const start = new Date("2026-08-01T00:00:00Z");
  const end = new Date("2026-09-01T00:00:00Z");

  const release = (publishedAt: string | null, draft = false) => ({
    repository: "vale",
    tagName: "v3.0.0",
    publishedAt: publishedAt === null ? null : new Date(publishedAt),
    draft,
  });

  /** A context holding only what the recap reads. */
  const context = (over: {
    merged?: { total: number; authors: string[] };
    veterans?: string[];
    releases?: ReturnType<typeof release>[];
    counts?: { packages: number; newSponsors: number };
  }) =>
    ({
      github: {
        mergedPullRequestsBetween: async () => over.merged ?? { total: 0, authors: [] },
        hasMergedPullRequestBefore: async (login: string) =>
          (over.veterans ?? []).includes(login),
        listRecentReleases: async () => over.releases ?? [],
      },
      store: {
        recapCounts: async () => over.counts ?? { packages: 0, newSponsors: 0 },
      },
    }) as unknown as BotContext;

  it("names only the authors who had not landed anything before", async () => {
    const recap = await gatherRecap(
      context({ merged: { total: 9, authors: ["ava", "jdkato"] }, veterans: ["jdkato"] }),
      start,
      end,
    );

    assert.deepEqual(recap.newContributors, ["ava"]);
    assert.equal(recap.mergedPullRequests, 9);
  });

  it("counts releases published in the month, not ones claimed during it", async () => {
    // A fresh install claims years of releases in one sweep; every one of
    // them was published long before the month the bot arrived.
    const recap = await gatherRecap(
      context({
        releases: [
          release("2026-08-14T12:00:00Z"),
          release("2026-08-31T23:59:59Z"),
          release("2026-07-31T23:59:59Z"),
          release("2026-09-01T00:00:00Z"),
          release(null),
        ],
      }),
      start,
      end,
    );

    assert.equal(recap.releases, 2);
  });

  it("ignores a draft release, which nobody has seen", async () => {
    const recap = await gatherRecap(
      context({ releases: [release("2026-08-14T12:00:00Z", true)] }),
      start,
      end,
    );

    assert.equal(recap.releases, 0);
  });

  it("takes packages and sponsors from the store, which times them honestly", async () => {
    const recap = await gatherRecap(
      context({ counts: { packages: 3, newSponsors: 1 } }),
      start,
      end,
    );

    assert.equal(recap.packages, 3);
    assert.equal(recap.newSponsors, 1);
  });
});
