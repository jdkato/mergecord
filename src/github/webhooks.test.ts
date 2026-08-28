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

  const labelsOf = (body: unknown) => {
    const event = parseEvent("pull_request", body);
    return event && "labels" in event ? event.labels : null;
  };

  it("carries labels through for significance filtering", () => {
    const labelled = {
      ...merged,
      pull_request: { ...merged.pull_request, labels: [{ name: "enhancement" }, { name: "breaking" }] },
    };
    assert.deepEqual(labelsOf(labelled), ["enhancement", "breaking"]);
  });

  it("tolerates a missing or oddly shaped labels array", () => {
    assert.deepEqual(labelsOf(merged), []);

    const odd = { ...merged, pull_request: { ...merged.pull_request, labels: [{ name: "" }, "plain"] } };
    assert.deepEqual(labelsOf(odd), ["plain"]);
  });
});

describe("parseEvent: sponsorship", () => {
  const payload = {
    action: "created",
    sponsorship: {
      privacy_level: "public",
      sponsor: { node_id: "MDQ6VXNlcjE=", id: 1, login: "alice" },
      tier: { monthly_price_in_cents: 10_000, is_one_time: false },
    },
  };

  const privacyOf = (body: unknown) => {
    const event = parseEvent("sponsorship", body);
    return event && "isPrivate" in event ? event.isPrivate : null;
  };

  it("treats an explicit public sponsorship as public", () => {
    assert.equal(privacyOf(payload), false);
  });

  it("treats a private sponsorship as private", () => {
    const priv = { ...payload, sponsorship: { ...payload.sponsorship, privacy_level: "private" } };
    assert.equal(privacyOf(priv), true);
  });

  it("defaults to private when the privacy level is missing or unrecognised", () => {
    // Failing closed matters here: guessing wrong exposes someone who asked
    // not to be named.
    const missing = { ...payload, sponsorship: { ...payload.sponsorship, privacy_level: undefined } };
    const odd = { ...payload, sponsorship: { ...payload.sponsorship, privacy_level: "SOMETHING_NEW" } };

    assert.equal(privacyOf(missing), true);
    assert.equal(privacyOf(odd), true);
  });

  it("is case-insensitive about the privacy level", () => {
    const upper = { ...payload, sponsorship: { ...payload.sponsorship, privacy_level: "PUBLIC" } };
    assert.equal(privacyOf(upper), false);
  });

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

describe("parseEvent: issues", () => {
  const issue = { number: 7, title: "Broken", html_url: "https://github.com/x/y/issues/7", state_reason: "completed" };

  it("reads a close with its reason", () => {
    const event = parseEvent("issues", { action: "closed", issue, repository: { name: "vale" } });
    assert.deepEqual(event, {
      kind: "issue_closed",
      repository: "vale",
      number: 7,
      title: "Broken",
      htmlUrl: "https://github.com/x/y/issues/7",
      stateReason: "completed",
    });
  });

  it("reads a labeling", () => {
    const event = parseEvent("issues", {
      action: "labeled",
      issue,
      label: { name: "good first issue" },
      repository: { name: "vale" },
    });
    assert.equal(event?.kind, "issue_labeled");
    assert.equal((event as { label: string }).label, "good first issue");
  });

  it("ignores other actions, and pull requests wearing an issue hat", () => {
    assert.equal(parseEvent("issues", { action: "opened", issue, repository: { name: "vale" } }), null);
    assert.equal(
      parseEvent("issues", {
        action: "closed",
        issue: { ...issue, pull_request: {} },
        repository: { name: "vale" },
      }),
      null,
    );
  });
});
