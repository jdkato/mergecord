import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseConfig } from "../config/load.js";
import { isSignificant } from "./handler.js";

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

const contextWith = (feed: string) => ({ config: parseConfig(`${BASE}${feed}`, {}) });

describe("isSignificant", () => {
  it("posts nothing when no labels are configured", () => {
    // The default has to be silence: a feed that posts every merge is the
    // thing the feed exists to avoid.
    const ctx = contextWith("");
    assert.equal(isSignificant(ctx, ["enhancement", "bug"]), false);
  });

  it("matches a configured label", () => {
    const ctx = contextWith(`
feed:
  significant_pr_labels:
    - enhancement
    - breaking-change
`);

    assert.equal(isSignificant(ctx, ["enhancement"]), true);
    assert.equal(isSignificant(ctx, ["bug", "breaking-change"]), true);
  });

  it("ignores a merge carrying only unlisted labels", () => {
    const ctx = contextWith(`
feed:
  significant_pr_labels:
    - enhancement
`);

    assert.equal(isSignificant(ctx, ["bug", "chore"]), false);
    assert.equal(isSignificant(ctx, []), false);
  });

  it("compares labels case-insensitively", () => {
    // GitHub does not normalise label case, so neither side can assume it.
    const ctx = contextWith(`
feed:
  significant_pr_labels:
    - Breaking-Change
`);

    assert.equal(isSignificant(ctx, ["breaking-change"]), true);
    assert.equal(isSignificant(ctx, ["BREAKING-CHANGE"]), true);
  });
});
