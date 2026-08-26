import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { median } from "./client.js";

describe("median", () => {
  it("takes the middle value of an odd-length list", () => {
    assert.equal(median([9, 1, 5]), 5);
  });

  it("averages the two middle values of an even-length list", () => {
    assert.equal(median([1, 2, 8, 100]), 5);
  });

  it("handles a single value and leaves the input unsorted", () => {
    assert.equal(median([7]), 7);
    const input = [3, 1, 2];
    median(input);
    assert.deepEqual(input, [3, 1, 2]);
  });
});
