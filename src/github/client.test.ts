import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chunkTerms, recentPublished, releasePage } from "./client.js";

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

describe("release paging", () => {
  it("asks for a page deep enough to see past a run of drafts", () => {
    assert.equal(releasePage(5), 30);
    assert.equal(releasePage(100), 100);
    assert.equal(releasePage(500), 100);
  });

  it("returns the wanted number of published releases, skipping drafts listed ahead of them", () => {
    const listed = [
      { tag: "draft-1", draft: true },
      { tag: "draft-2", draft: true },
      { tag: "v1.3.0", draft: false },
      { tag: "v1.2.1", draft: false },
      { tag: "v1.2.0", draft: false },
    ];
    assert.deepEqual(
      recentPublished(listed, 2).map((r) => r.tag),
      ["v1.3.0", "v1.2.1"],
    );
  });
});
