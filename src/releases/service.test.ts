import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ChannelType, Collection } from "discord.js";

import { parseConfig } from "../config/load.js";
import type { BotContext } from "../discord/context.js";
import type { ReleaseSummary } from "../github/client.js";
import { SqliteStore } from "../store/sqlite.js";
import { pollReleases } from "./service.js";

const CONFIG = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
  external_repositories:
    - ChrisChinchilla/vale-vscode
discord:
  guild_id: "1"
  channels:
    releases: releases
    project_feed: feed
`;

const release = (repository: string, id: number, tag: string, published: string): ReleaseSummary => ({
  id,
  repository,
  tagName: tag,
  name: tag,
  body: "What changed",
  htmlUrl: `https://github.com/${repository}/releases/tag/${tag}`,
  prerelease: false,
  draft: false,
  publishedAt: new Date(published),
  author: { login: "someone", avatarUrl: "https://github.com/someone.png" },
});

/** What was posted where, and whether a thread was opened on it. */
let sent: { channel: string; body: string; threaded: boolean }[];
let store: SqliteStore;

/** A guild whose channels record what they are sent. */
function fakeClient(names: string[]) {
  const channels = new Collection<string, unknown>();

  names.forEach((name, index) => {
    channels.set(String(index), {
      type: ChannelType.GuildText,
      name,
      isTextBased: () => true,
      send: async (payload: { components: { toJSON(): unknown }[] }) => {
        const entry = {
          channel: name,
          body: JSON.stringify(payload.components.map((component) => component.toJSON())),
          threaded: false,
        };
        sent.push(entry);
        return {
          startThread: async () => {
            entry.threaded = true;
            return {};
          },
        };
      },
    });
  });

  const guild = { channels: { cache: channels, fetch: async () => null } };
  return { guilds: { cache: new Map([["1", guild]]), fetch: async () => guild } };
}

function context(options: {
  channels: string[];
  internal: () => ReleaseSummary[];
  external: () => ReleaseSummary[];
  /** The configured repositories, when a test is about the list changing. */
  repositories?: string[];
  /** Third-party repositories the listing could not read. */
  unreadable?: string[];
}): BotContext {
  return {
    config: parseConfig(CONFIG, {}),
    store,
    client: fakeClient(options.channels),
    github: {
      repositories: options.repositories ?? ["vale"],
      externalRepositories: [VSCODE],
      unreadableExternalRepositories: options.unreadable ?? [],
      listRecentReleases: async () => options.internal(),
      listRecentExternalReleases: async () => options.external(),
    },
  } as unknown as BotContext;
}

const VSCODE = "ChrisChinchilla/vale-vscode";

beforeEach(() => {
  sent = [];
  store = SqliteStore.open(":memory:");
});

describe("pollReleases", () => {
  it("claims what already exists on a repository's first poll", async () => {
    const ctx = context({
      channels: ["releases", "feed"],
      internal: () => [release("vale", 1, "v3.0.0", "2026-08-01")],
      external: () => [release(VSCODE, 100, "v1.1.1", "2026-09-02")],
    });

    assert.deepEqual(await pollReleases(ctx), { announced: 0, seeded: 2 });
    assert.equal(sent.length, 0);
  });

  it("sends a third-party release to the feed, and a project one to the releases channel", async () => {
    let internal = [release("vale", 1, "v3.0.0", "2026-08-01")];
    let external = [release(VSCODE, 100, "v1.1.1", "2026-09-02")];

    const ctx = context({
      channels: ["releases", "feed"],
      internal: () => internal,
      external: () => external,
    });

    await pollReleases(ctx);

    internal = [release("vale", 2, "v3.1.0", "2026-09-10"), ...internal];
    external = [release(VSCODE, 101, "v1.2.1", "2026-09-11"), ...external];

    assert.deepEqual(await pollReleases(ctx), { announced: 2, seeded: 0 });
    assert.deepEqual(
      sent.map((entry) => entry.channel),
      ["releases", "feed"],
    );

    // Ecosystem news is attributed as such, and stays threadless: a feed is
    // read, not discussed.
    const [project, ecosystem] = sent;
    assert.equal(project?.threaded, true);
    assert.match(ecosystem?.body ?? "", /third-party release/);
    assert.match(ecosystem?.body ?? "", /vale-vscode v1\.2\.1/);
    assert.equal(ecosystem?.threaded, false);
  });

  it("announces a release exactly once", async () => {
    const external = [release(VSCODE, 100, "v1.1.1", "2026-09-02")];
    const ctx = context({ channels: ["releases", "feed"], internal: () => [], external: () => external });

    await pollReleases(ctx);
    external.unshift(release(VSCODE, 101, "v1.2.1", "2026-09-11"));

    assert.equal((await pollReleases(ctx)).announced, 1);
    assert.equal((await pollReleases(ctx)).announced, 0);
    assert.equal(sent.length, 1);
  });

  it("keeps a release for a later poll when the feed channel is missing", async () => {
    const channels = ["releases"];
    const external = [release(VSCODE, 100, "v1.1.1", "2026-09-02")];
    const seeding = context({ channels, internal: () => [], external: () => external });

    await pollReleases(seeding);
    external.unshift(release(VSCODE, 101, "v1.2.1", "2026-09-11"));

    // Nowhere to post it: the claim has to be released, or the release is
    // lost for good the moment the channel appears.
    assert.deepEqual(await pollReleases(seeding), { announced: 0, seeded: 0 });
    assert.equal(sent.length, 0);

    const withFeed = context({
      channels: ["releases", "feed"],
      internal: () => [],
      external: () => external,
    });

    assert.deepEqual(await pollReleases(withFeed), { announced: 1, seeded: 0 });
    assert.equal(sent[0]?.channel, "feed");
  });

  it("seeds a repository added to the config later, without replaying its history", async () => {
    const external = [release(VSCODE, 100, "v1.1.1", "2026-09-02")];
    const ctx = context({
      channels: ["releases", "feed"],
      repositories: [],
      internal: () => [],
      external: () => external,
    });

    await pollReleases(ctx);

    // A repository the database has never seen claims its back catalogue
    // silently, however long that catalogue is.
    const withVale = context({
      channels: ["releases", "feed"],
      internal: () => [release("vale", 1, "v3.0.0", "2026-08-01")],
      external: () => external,
    });

    assert.deepEqual(await pollReleases(withVale), { announced: 0, seeded: 1 });
    assert.equal(sent.length, 0);
  });

  it("treats a repository it cannot read as one it has not seen", async () => {
    // Reading nothing because the token cannot see the repository is not the
    // same as a repository with nothing in it, and recording the first as if
    // it were the second would leave its whole catalogue to be announced the
    // moment the token is fixed.
    const blocked = context({
      channels: ["releases", "feed"],
      internal: () => [],
      external: () => [],
      unreadable: [VSCODE],
    });

    assert.deepEqual(await pollReleases(blocked), { announced: 0, seeded: 0 });

    const catalogue = [
      release(VSCODE, 101, "v1.2.1", "2026-09-11"),
      release(VSCODE, 100, "v1.1.1", "2026-09-02"),
    ];

    // Access arrives: the catalogue is claimed silently, as it would have been
    // on any other first sighting.
    const readable = context({
      channels: ["releases", "feed"],
      internal: () => [],
      external: () => catalogue,
    });

    assert.deepEqual(await pollReleases(readable), { announced: 0, seeded: 2 });
    assert.equal(sent.length, 0);

    // And what comes after it is announced.
    catalogue.unshift(release(VSCODE, 102, "v1.3.0", "2026-09-20"));
    assert.deepEqual(await pollReleases(readable), { announced: 1, seeded: 0 });
    assert.equal(sent[0]?.channel, "feed");
  });
});
