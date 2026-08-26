import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractGithubLogin, monthlyValue } from "./client.js";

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

describe("monthlyValue", () => {
  const node = (frequency: string | null, cents: number | null) => ({
    frequency,
    amount: cents === null ? null : { valueInCents: cents },
  });

  it("passes monthly amounts through", () => {
    assert.equal(monthlyValue(node("MONTHLY", 1000)), 1000);
  });

  it("spreads yearly amounts across twelve months", () => {
    assert.equal(monthlyValue(node("YEARLY", 12000)), 1000);
    assert.equal(monthlyValue(node("YEARLY", 10000)), 833);
  });

  it("gives one-time and unknown frequencies no recurring value", () => {
    assert.equal(monthlyValue(node("ONETIME", 5000)), 0);
    assert.equal(monthlyValue(node(null, 5000)), 0);
  });

  it("handles a missing amount", () => {
    assert.equal(monthlyValue(node("MONTHLY", null)), 0);
    assert.equal(monthlyValue(node("MONTHLY", 0)), 0);
  });
});
