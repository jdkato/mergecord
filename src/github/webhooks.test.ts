import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

import { isSponsorshipEnding, parseEvent, verifySignature } from "./webhooks.js";

const SECRET = "s3cret";
const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

describe("verifySignature", () => {
  it("accepts a correct signature", () => {
    const body = '{"action":"published"}';
    assert.equal(verifySignature(SECRET, body, sign(body)), true);
  });

  it("rejects a signature computed over different bytes", () => {
    const body = '{"action":"published"}';
    assert.equal(verifySignature(SECRET, '{"action":"deleted"}', sign(body)), false);
  });

  it("rejects a signature made with the wrong secret", () => {
    const body = '{"action":"published"}';
    const wrong = `sha256=${createHmac("sha256", "other").update(body).digest("hex")}`;
    assert.equal(verifySignature(SECRET, body, wrong), false);
  });

  it("rejects a missing or malformed header without throwing", () => {
    const body = "{}";
    assert.equal(verifySignature(SECRET, body, undefined), false);
    assert.equal(verifySignature(SECRET, body, ""), false);
    assert.equal(verifySignature(SECRET, body, "sha256=short"), false);
    assert.equal(verifySignature(SECRET, body, "garbage"), false);
  });

  it("verifies raw bytes, matching what GitHub signs", () => {
    const body = Buffer.from('{"emoji":"🎉"}', "utf8");
    const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    assert.equal(verifySignature(SECRET, body, signature), true);
  });
});

describe("parseEvent: release", () => {
  const payload = (overrides: Record<string, unknown> = {}) => ({
    action: "published",
    repository: { name: "vale" },
    release: { id: 42, draft: false, ...(overrides.release as object) },
    ...overrides,
  });

  it("narrows a published release", () => {
    assert.deepEqual(parseEvent("release", payload()), {
      kind: "release",
      action: "published",
      repository: "vale",
      releaseId: 42,
    });
  });

  it("ignores edits and deletions", () => {
    assert.equal(parseEvent("release", payload({ action: "edited" })), null);
    assert.equal(parseEvent("release", payload({ action: "deleted" })), null);
  });

  it("ignores drafts", () => {
    assert.equal(parseEvent("release", payload({ release: { id: 42, draft: true } })), null);
  });
});

describe("parseEvent: pull_request", () => {
  const merged = {
    action: "closed",
    repository: { name: "vale-ls" },
    pull_request: {
      number: 742,
      title: "Add support for XYZ",
      html_url: "https://github.com/vale-cli/vale-ls/pull/742",
      merged: true,
      merged_at: "2025-05-01T12:00:00Z",
      user: { id: 7, login: "alice" },
    },
  };

  it("narrows a merged pull request", () => {
    const event = parseEvent("pull_request", merged);
    assert.equal(event?.kind, "pull_request_merged");
    assert.deepEqual(event && "author" in event ? event.author : null, { id: 7, login: "alice" });
  });

  it("ignores a pull request closed without merging", () => {
    const closed = { ...merged, pull_request: { ...merged.pull_request, merged: false, merged_at: null } };
    assert.equal(parseEvent("pull_request", closed), null);
  });

  it("ignores opened and synchronized actions", () => {
    assert.equal(parseEvent("pull_request", { ...merged, action: "opened" }), null);
    assert.equal(parseEvent("pull_request", { ...merged, action: "synchronize" }), null);
  });
});

describe("parseEvent: sponsorship", () => {
  const payload = {
    action: "created",
    sponsorship: {
      sponsor: { node_id: "MDQ6VXNlcjE=", id: 1, login: "alice" },
      tier: { monthly_price_in_cents: 10_000, is_one_time: false },
    },
  };

  it("prefers the stable node ID over the numeric ID", () => {
    const event = parseEvent("sponsorship", payload);
    assert.equal(event?.kind, "sponsorship");
    assert.equal(event && "accountId" in event ? event.accountId : null, "MDQ6VXNlcjE=");
  });

  it("carries the monthly amount through for tier thresholds", () => {
    const event = parseEvent("sponsorship", payload);
    assert.equal(event && "monthlyAmountCents" in event ? event.monthlyAmountCents : null, 10_000);
  });
});

describe("parseEvent: ignored traffic", () => {
  it("returns null for events the bot does not act on", () => {
    for (const name of ["push", "issue_comment", "star", "fork", "workflow_run"]) {
      assert.equal(parseEvent(name, { action: "created" }), null);
    }
  });

  it("returns null for a malformed payload rather than throwing", () => {
    assert.equal(parseEvent("release", null), null);
    assert.equal(parseEvent("release", "not-an-object"), null);
    assert.equal(parseEvent("release", { action: "published" }), null);
    assert.equal(parseEvent("pull_request", { action: "closed" }), null);
  });
});

describe("isSponsorshipEnding", () => {
  it("treats cancellation as the end of a sponsorship", () => {
    assert.equal(isSponsorshipEnding("cancelled"), true);
    assert.equal(isSponsorshipEnding("created"), false);
    assert.equal(isSponsorshipEnding("tier_changed"), false);
  });
});
