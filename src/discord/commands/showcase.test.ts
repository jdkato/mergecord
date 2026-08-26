import assert from "node:assert/strict";
import { ChannelType } from "discord.js";
import type { TextBasedChannel } from "discord.js";
import { describe, it } from "node:test";

import { firstUrl, PROMOTED_TAG_NAME, slug, suggestContext, tagPromotedThread } from "./showcase.js";

describe("firstUrl", () => {
  it("finds the first https link in a message", () => {
    assert.equal(
      firstUrl("We use Vale, see https://github.com/acme/docs for our config"),
      "https://github.com/acme/docs",
    );
  });

  it("drops trailing sentence punctuation", () => {
    assert.equal(firstUrl("Config at https://acme.example/docs."), "https://acme.example/docs");
    assert.equal(firstUrl("See https://acme.example/a,"), "https://acme.example/a");
  });

  it("does not pick up markdown or angle bracket wrappers", () => {
    assert.equal(firstUrl("<https://acme.example/a>"), "https://acme.example/a");
    assert.equal(firstUrl("[docs](https://acme.example/a)"), "https://acme.example/a");
  });

  it("returns null when there is no https link", () => {
    assert.equal(firstUrl("no links here"), null);
    // The site requires https, so an http link is not a usable suggestion.
    assert.equal(firstUrl("http://insecure.example"), null);
  });
});

describe("suggestContext", () => {
  it("takes the opening sentence", () => {
    assert.equal(
      suggestContext("We lint our docs with Vale. We also use it in CI."),
      "We lint our docs with Vale.",
    );
  });

  it("adds punctuation, since the site requires a complete sentence", () => {
    assert.equal(suggestContext("We lint our docs with Vale"), "We lint our docs with Vale.");
  });

  it("collapses whitespace and drops code blocks", () => {
    const content = "We use Vale.\n```ini\nStylesPath = styles\n```\nIt is great.";
    assert.equal(suggestContext(content), "We use Vale.");
  });

  it("truncates a long opening sentence on a word boundary", () => {
    const result = suggestContext(`${"word ".repeat(80)}end`, 50);

    assert.ok(result.length <= 51, result);
    assert.ok(result.endsWith("…"), result);
  });

  it("returns an empty string for an empty message", () => {
    assert.equal(suggestContext("   \n  "), "");
    assert.equal(suggestContext("```only code```"), "");
  });
});

describe("slug", () => {
  it("makes a branch-safe name", () => {
    assert.equal(slug("Amazon Web Services"), "amazon-web-services");
    assert.equal(slug("Grafana Labs"), "grafana-labs");
  });

  it("strips punctuation and collapses separators", () => {
    assert.equal(slug("Acme, Inc."), "acme-inc");
    assert.equal(slug("  --Acme--  "), "acme");
  });

  it("falls back rather than producing an empty branch name", () => {
    assert.equal(slug("!!!"), "adopter");
    assert.equal(slug(""), "adopter");
  });
});

interface FakeForum {
  type: ChannelType;
  availableTags: { id: string; name: string; moderated?: boolean }[];
  setAvailableTags(tags: { id?: string; name: string; moderated?: boolean }[]): Promise<FakeForum>;
}

/** Stand-in forum post; tagPromotedThread only reads tags and the parent. */
function thread(options: {
  parentType?: ChannelType;
  availableTags?: { id: string; name: string }[];
  appliedTags?: string[];
}) {
  const applied: string[][] = [];
  const created: { name: string; moderated?: boolean }[][] = [];

  const parent: FakeForum = {
    type: options.parentType ?? ChannelType.GuildForum,
    availableTags: options.availableTags ?? [],
    async setAvailableTags(tags) {
      created.push(tags.filter((tag) => !("id" in tag)) as { name: string }[]);
      parent.availableTags = tags.map((tag, index) => ({
        id: "id" in tag && tag.id ? tag.id : `new-${index}`,
        name: tag.name,
      }));
      return parent;
    },
  };

  const channel = {
    isThread: () => true,
    parent,
    appliedTags: options.appliedTags ?? [],
    async setAppliedTags(tags: string[]) {
      applied.push(tags);
    },
  } as unknown as TextBasedChannel;

  return { channel, applied, created };
}

describe("tagPromotedThread", () => {
  it("applies an existing tag by name, case-insensitively", async () => {
    const { channel, applied, created } = thread({
      availableTags: [{ id: "t1", name: "on the WEBSITE" }],
    });

    assert.equal(await tagPromotedThread(channel), true);
    assert.deepEqual(applied, [["t1"]]);
    assert.deepEqual(created, []);
  });

  it("creates the tag on first use, moderated", async () => {
    const { channel, applied, created } = thread({
      availableTags: [{ id: "t1", name: "Question" }],
    });

    assert.equal(await tagPromotedThread(channel), true);
    assert.deepEqual(created, [[{ name: PROMOTED_TAG_NAME, moderated: true }]]);
    assert.equal(applied.length, 1);
  });

  it("is idempotent for a post already tagged", async () => {
    const { channel, applied } = thread({
      availableTags: [{ id: "t1", name: PROMOTED_TAG_NAME }],
      appliedTags: ["t1"],
    });

    assert.equal(await tagPromotedThread(channel), true);
    assert.deepEqual(applied, []);
  });

  it("never displaces tags on a post already carrying five", async () => {
    const { channel, applied } = thread({
      availableTags: [{ id: "t1", name: PROMOTED_TAG_NAME }],
      appliedTags: ["a", "b", "c", "d", "e"],
    });

    assert.equal(await tagPromotedThread(channel), false);
    assert.deepEqual(applied, []);
  });

  it("gives up quietly when the forum is at the tag limit", async () => {
    const { channel, created } = thread({
      availableTags: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `Tag ${i}` })),
    });

    assert.equal(await tagPromotedThread(channel), false);
    assert.deepEqual(created, []);
  });

  it("leaves posts outside a forum alone", async () => {
    const { channel } = thread({ parentType: ChannelType.GuildText });

    assert.equal(await tagPromotedThread(channel), false);
    assert.equal(await tagPromotedThread(null), false);
  });
});
