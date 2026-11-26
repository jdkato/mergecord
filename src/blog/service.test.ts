import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ChannelType, Collection } from "discord.js";

import { parseConfig } from "../config/load.js";
import type { BotContext } from "../discord/context.js";
import { SqliteStore } from "../store/sqlite.js";
import type { BlogPost } from "./feed.js";
import { sweepBlog } from "./service.js";

const CONFIG = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
  channels:
    project_feed: project-feed
blog:
  feed_url: https://vale.sh/blog/rss.xml
`;

const post = (slug: string, date: string): BlogPost => ({
  guid: `https://vale.sh/blog/${slug}`,
  title: slug,
  url: `https://vale.sh/blog/${slug}`,
  description: null,
  publishedAt: new Date(date),
  imageUrl: null,
  categories: [],
});

let store: SqliteStore;
let sent: string[];
let ctx: BotContext;

/** A guild with one text channel that records what it is sent. */
function fakeClient(channelName: string | null) {
  const channel = {
    type: ChannelType.GuildText,
    name: channelName,
    isTextBased: () => true,
    send: async (payload: { components: { toJSON(): unknown }[] }) => {
      sent.push(JSON.stringify(payload.components.map((c) => c.toJSON())));
      return {};
    },
  };
  const channels = new Collection<string, typeof channel>();
  if (channelName) channels.set("10", channel);

  const guild = { channels: { cache: channels, fetch: async () => null } };
  return { guilds: { cache: new Map([["1", guild]]), fetch: async () => guild } };
}

beforeEach(() => {
  store = SqliteStore.open(":memory:");
  sent = [];
  ctx = {
    config: parseConfig(CONFIG, {}),
    store,
    client: fakeClient("project-feed"),
  } as unknown as BotContext;
});

describe("sweepBlog", () => {
  it("seeds silently on the first run and announces only what arrives later", async () => {
    const first = await sweepBlog(ctx, async () => [post("openapi", "2026-03-13")]);
    assert.deepEqual(first, { total: 1, announced: 0 });
    assert.equal(sent.length, 0);

    const second = await sweepBlog(ctx, async () => [post("voices", "2026-04-01"), post("openapi", "2026-03-13")]);
    assert.deepEqual(second, { total: 2, announced: 1 });
    assert.match(sent[0] ?? "", /voices/);
  });

  it("announces a post exactly once", async () => {
    await sweepBlog(ctx, async () => []);
    await sweepBlog(ctx, async () => [post("voices", "2026-04-01")]);
    await sweepBlog(ctx, async () => [post("voices", "2026-04-01")]);
    assert.equal(sent.length, 1);
  });

  it("posts a burst oldest first", async () => {
    await sweepBlog(ctx, async () => []);
    await sweepBlog(ctx, async () => [post("newer", "2026-05-01"), post("older", "2026-04-01")]);
    assert.match(sent[0] ?? "", /older/);
    assert.match(sent[1] ?? "", /newer/);
  });

  it("retries a post the channel could not take", async () => {
    await sweepBlog(ctx, async () => []);

    ctx.client = fakeClient(null) as unknown as BotContext["client"];
    assert.deepEqual(await sweepBlog(ctx, async () => [post("voices", "2026-04-01")]), { total: 1, announced: 0 });

    ctx.client = fakeClient("project-feed") as unknown as BotContext["client"];
    assert.deepEqual(await sweepBlog(ctx, async () => [post("voices", "2026-04-01")]), { total: 1, announced: 1 });
  });

  it("skips a post in a configured category, and never announces it later", async () => {
    ctx.config = parseConfig(`${CONFIG}  skip_categories: [releases]\n`, {});
    await sweepBlog(ctx, async () => []);

    const release = { ...post("vale-3-29", "2026-11-26"), categories: ["Releases"] };
    assert.deepEqual(await sweepBlog(ctx, async () => [release, post("voices", "2026-04-01")]), { total: 2, announced: 1 });
    assert.equal(sent.length, 1);
    assert.match(sent[0] ?? "", /voices/);

    ctx.config = parseConfig(CONFIG, {});
    await sweepBlog(ctx, async () => [release]);
    assert.equal(sent.length, 1);
  });

  it("does nothing when the blog is not configured", async () => {
    ctx.config = parseConfig(CONFIG.replace(/blog:[\s\S]*$/, ""), {});
    assert.deepEqual(await sweepBlog(ctx, async () => [post("voices", "2026-04-01")]), { total: 0, announced: 0 });
  });
});
