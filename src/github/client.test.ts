import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chunkTerms, isUnreachable } from "./client.js";

describe("chunkTerms", () => {
  it("keeps everything in one batch when it fits", () => {
    assert.deepEqual(chunkTerms(["a", "b", "c"], 20), [["a", "b", "c"]]);
  });

  it("splits when the budget would be exceeded", () => {
    assert.deepEqual(chunkTerms(["aaaa", "bbbb", "cccc"], 10), [["aaaa", "bbbb"], ["cccc"]]);
  });

  it("never returns an empty batch", () => {
    assert.deepEqual(chunkTerms([], 10), []);
    // A term longer than the budget still travels, alone.
    assert.deepEqual(chunkTerms(["xxxxxxxxxxxx", "y"], 10), [["xxxxxxxxxxxx"], ["y"]]);
  });
});

describe("isUnreachable", () => {
  it("treats a repository the token cannot see as permanent", () => {
    // GitHub answers 404 rather than 403 for a repository the credential is
    // not allowed to know about, so both mean the same thing here.
    assert.equal(isUnreachable({ status: 404 }), true);
    assert.equal(isUnreachable({ status: 403 }), true);
    assert.equal(isUnreachable({ status: 401 }), true);
  });

  it("treats everything else as worth trying again", () => {
    assert.equal(isUnreachable({ status: 429 }), false);
    assert.equal(isUnreachable({ status: 502 }), false);
    assert.equal(isUnreachable(new Error("socket hang up")), false);
    assert.equal(isUnreachable({ status: "404" }), false);
    assert.equal(isUnreachable(null), false);
  });
});
