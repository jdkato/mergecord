import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { releaseTitle } from "./embeds.js";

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
