import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseConfig } from "../config/load.js";
import { isReady, requiredChannels, type SetupReport } from "./setup.js";

const BASE = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
`;

const configWith = (extra: string) => parseConfig(`${BASE}${extra}`, {});

describe("requiredChannels", () => {
  it("asks for nothing when no channel is configured", () => {
    // Every channel is optional; unset means the feature is simply off.
    assert.deepEqual(requiredChannels(configWith("")), []);
  });

  it("lists only the channels actually configured", () => {
    const config = configWith(`
  channels:
    releases: releases
    status: project-status
`);

    assert.deepEqual(
      requiredChannels(config).map((c) => c.reference),
      ["releases", "project-status"],
    );
  });

  it("includes the welcome channel, which lives outside the discord block", () => {
    const config = configWith(`
onboarding:
  welcome_channel: welcome
`);

    assert.deepEqual(
      requiredChannels(config).map((c) => c.key),
      ["onboarding.welcome_channel"],
    );
  });

  it("names the config key for each, so a missing one is findable", () => {
    const config = configWith(`
  channels:
    releases: releases
    project_feed: project-feed
    status: project-status
onboarding:
  welcome_channel: welcome
`);

    assert.deepEqual(
      requiredChannels(config).map((c) => c.key),
      [
        "discord.channels.releases",
        "discord.channels.project_feed",
        "discord.channels.status",
        "onboarding.welcome_channel",
      ],
    );
  });

  it("explains what each channel is for", () => {
    const config = configWith("\n  channels:\n    releases: releases\n");
    assert.match(requiredChannels(config)[0]!.purpose, /Release announcements/);
  });
});

describe("isReady", () => {
  const report = (over: Partial<SetupReport> = {}): SetupReport => ({
    channels: [],
    roles: [],
    missingPermissions: [],
    canCreateChannels: true,
    canCreateRoles: true,
    externalRepositories: [],
    ...over,
  });

  const channel = (state: "found" | "missing") => ({
    channel: { key: "k", reference: "r", purpose: "p" },
    state,
  });

  const role = (state: "managed" | "missing" | "above-bot", drift: ("color" | "hoist")[] = []) => ({
    key: "c",
    name: "Contributor",
    state,
    drift,
  });

  it("is ready when nothing is configured", () => {
    assert.equal(isReady(report()), true);
  });

  it("is not ready with a missing channel", () => {
    assert.equal(isReady(report({ channels: [channel("missing")] })), false);
    assert.equal(isReady(report({ channels: [channel("found")] })), true);
  });

  it("is not ready with a missing role", () => {
    assert.equal(isReady(report({ roles: [role("missing")] })), false);
  });

  it("is not ready with a role above the bot, which it cannot fix itself", () => {
    assert.equal(isReady(report({ roles: [role("above-bot")] })), false);
  });

  it("is not ready when a role's styling differs from the config", () => {
    assert.equal(isReady(report({ roles: [role("managed", ["color"])] })), false);
    assert.equal(isReady(report({ roles: [role("managed", ["hoist"])] })), false);
    assert.equal(isReady(report({ roles: [role("managed")] })), true);
  });

  it("is not ready with a missing permission", () => {
    assert.equal(isReady(report({ missingPermissions: ["Manage Roles"] })), false);
  });

  it("is not ready when the token cannot read a third-party repository", () => {
    // Nothing in Discord shows this: the feed simply never mentions the
    // repository, which looks exactly like a repository that never releases.
    const unreadable = { repository: "owner/repo", readable: false, reason: "Not Found" };
    assert.equal(isReady(report({ externalRepositories: [unreadable] })), false);
    assert.equal(
      isReady(report({ externalRepositories: [{ ...unreadable, readable: true, reason: null }] })),
      true,
    );
  });
});
