import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { linkifyReleaseNotes, parseWelcome, releaseTitle } from "./embeds.js";

describe("releaseTitle", () => {
  it("appends the name only when it says something the tag does not", () => {
    assert.equal(
      releaseTitle({ repository: "vale", tagName: "v3.19.0", name: "MDX overhaul" }),
      "vale v3.19.0 — MDX overhaul",
    );
    assert.equal(releaseTitle({ repository: "vale", tagName: "v3.19.0", name: "v3.19.0" }), "vale v3.19.0");
    assert.equal(releaseTitle({ repository: "vale", tagName: "v3.19.0", name: "V3.19.0 " }), "vale v3.19.0");
    assert.equal(releaseTitle({ repository: "vale", tagName: "v3.19.0", name: null }), "vale v3.19.0");
  });
});

describe("linkifyReleaseNotes", () => {
  const url = "https://github.com/vale-cli/vale";

  it("links issue references and leading commit hashes", () => {
    assert.equal(
      linkifyReleaseNotes("- 405a7dab fix: strip delimiters (#1151)", "vale-cli", "vale"),
      `- [\`405a7da\`](${url}/commit/405a7dab) fix: strip delimiters ([#1151](${url}/issues/1151))`,
    );
  });

  it("leaves code spans and hex-looking words alone", () => {
    assert.equal(
      linkifyReleaseNotes("run `vale #1 --foo`", "vale-cli", "vale"),
      "run `vale #1 --foo`",
    );
    assert.equal(linkifyReleaseNotes("deadbeef cafe", "vale-cli", "vale"), "deadbeef cafe");
  });

  it("does not link mid-sentence hex or anchors", () => {
    assert.equal(
      linkifyReleaseNotes("see color #ff0000 maybe", "vale-cli", "vale"),
      "see color #ff0000 maybe",
    );
  });
});

describe("parseWelcome", () => {
  it("finds the newcomer and the wavers", () => {
    const texts = [
      "Welcome, <@123>! This server is where Vale gets built and talked about.",
      "-# 👋 <@456> <@789>",
    ];
    assert.deepEqual(parseWelcome(texts), { mention: "<@123>", wavers: ["<@456>", "<@789>"] });
  });

  it("handles a card nobody has waved on yet", () => {
    assert.deepEqual(parseWelcome(["Welcome, <@123>! Hi."]), { mention: "<@123>", wavers: [] });
  });

  it("returns null for a message that is not a welcome", () => {
    assert.deepEqual(parseWelcome(["## 📦 New package"]), { mention: null, wavers: [] });
  });
});
