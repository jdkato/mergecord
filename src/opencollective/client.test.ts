import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractGithubLogin } from "./client.js";

describe("extractGithubLogin", () => {
  it("pulls the login out of a GitHub social link", () => {
    assert.equal(
      extractGithubLogin([{ type: "GITHUB", url: "https://github.com/alice" }]),
      "alice",
    );
  });

  it("ignores non-GitHub links", () => {
    assert.equal(
      extractGithubLogin([
        { type: "WEBSITE", url: "https://example.com" },
        { type: "TWITTER", url: "https://twitter.com/alice" },
      ]),
      null,
    );
  });

  it("handles a trailing path or slash", () => {
    assert.equal(extractGithubLogin([{ type: "GITHUB", url: "https://github.com/alice/" }]), "alice");
    assert.equal(
      extractGithubLogin([{ type: "GITHUB", url: "http://www.github.com/alice-b?tab=repos" }]),
      "alice-b",
    );
  });

  it("returns null when there are no links at all", () => {
    assert.equal(extractGithubLogin(null), null);
    assert.equal(extractGithubLogin([]), null);
  });
});
