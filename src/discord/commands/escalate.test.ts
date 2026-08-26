import assert from "node:assert/strict";
import { PermissionFlagsBits } from "discord.js";
import type { GuildMember } from "discord.js";
import { describe, it } from "node:test";

import { parseConfig } from "../../config/load.js";
import type { BotContext } from "../context.js";
import { isPermitted, suggestTitle } from "./escalate.js";

const BASE = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
    - vale-ls
discord:
  guild_id: "1"
`;

const contextWith = (escalation: string) =>
  ({ config: parseConfig(`${BASE}${escalation}`, {}) }) as BotContext;

/** Stand-in member; isPermitted only reads permissions and role names. */
function member(options: { manageMessages?: boolean; roles?: string[] }): GuildMember {
  return {
    permissions: {
      has: (flag: bigint) =>
        flag === PermissionFlagsBits.ManageMessages && Boolean(options.manageMessages),
    },
    roles: {
      cache: {
        some: (fn: (role: { name: string }) => boolean) =>
          (options.roles ?? []).map((name) => ({ name })).some(fn),
      },
    },
  } as unknown as GuildMember;
}

describe("isPermitted", () => {
  it("falls back to Manage Messages when no roles are configured", () => {
    const ctx = contextWith("");

    assert.equal(isPermitted(ctx, member({ manageMessages: true })), true);
    assert.equal(isPermitted(ctx, member({ manageMessages: false })), false);
  });

  it("uses the configured roles instead of the permission when set", () => {
    const ctx = contextWith(`
escalation:
  allowed_roles:
    - Maintainer
`);

    assert.equal(isPermitted(ctx, member({ roles: ["Maintainer"] })), true);
    // Manage Messages alone is no longer sufficient once roles are named.
    assert.equal(isPermitted(ctx, member({ manageMessages: true, roles: ["Regular"] })), false);
  });

  it("matches configured role names case-insensitively", () => {
    const ctx = contextWith(`
escalation:
  allowed_roles:
    - maintainer
`);

    assert.equal(isPermitted(ctx, member({ roles: ["MAINTAINER"] })), true);
  });

  it("refuses when there is no member, as in a DM", () => {
    assert.equal(isPermitted(contextWith(""), null), false);
  });
});

describe("escalation config", () => {
  it("uses the only repository as the default when there is just one", () => {
    const config = parseConfig(
      `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
`,
      {},
    );

    assert.equal(config.escalation.defaultRepository, "vale");
  });

  it("has no default when several repositories exist and none is named", () => {
    assert.equal(contextWith("").config.escalation.defaultRepository, null);
  });

  it("rejects a default repository that is not configured", () => {
    assert.throws(
      () =>
        parseConfig(
          `${BASE}
escalation:
  default_repository: other
`,
          {},
        ),
      /not listed in github.repositories/,
    );
  });
});

describe("suggestTitle", () => {
  it("uses the first non-empty line", () => {
    assert.equal(suggestTitle("\n\nSupport XYZ\nmore detail"), "Support XYZ");
  });

  it("strips quoting and list markers", () => {
    assert.equal(suggestTitle("> - Support XYZ"), "Support XYZ");
    assert.equal(suggestTitle("## Support XYZ"), "Support XYZ");
  });

  it("truncates on a word boundary", () => {
    const title = suggestTitle("aaaa bbbb cccc dddd eeee", 12);

    assert.ok(title.length <= 13, title);
    assert.ok(title.endsWith("…"), title);
    assert.doesNotMatch(title, /\s…$/);
  });

  it("truncates mid-word only when there is no usable space", () => {
    const title = suggestTitle("a".repeat(40), 10);
    assert.equal(title, `${"a".repeat(10)}…`);
  });

  it("returns an empty string for an empty message", () => {
    assert.equal(suggestTitle("   \n  "), "");
  });
});
