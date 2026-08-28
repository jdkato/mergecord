import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { monthOf, previousMonthBounds } from "./recap.js";

describe("monthOf", () => {
  it("names the UTC month", () => {
    assert.equal(monthOf(new Date("2026-08-27T23:59:00Z")), "2026-08");
    assert.equal(monthOf(new Date("2026-01-01T00:00:00Z")), "2026-01");
  });
});

describe("previousMonthBounds", () => {
  it("spans exactly the month before, crossing years when needed", () => {
    const { start, end, label } = previousMonthBounds(new Date("2026-01-15T10:00:00Z"));
    assert.equal(start.toISOString(), "2025-12-01T00:00:00.000Z");
    assert.equal(end.toISOString(), "2026-01-01T00:00:00.000Z");
    assert.equal(label, "December 2025");
  });
});
