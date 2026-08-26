import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chunkTerms } from "./client.js";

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
