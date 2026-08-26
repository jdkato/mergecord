import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildEventEntry,
  EventValidationError,
  insertEvent,
  parseEventList,
  serializeEvents,
  validateEventEntry,
} from "./entry.js";

const input = (overrides: Partial<Record<"title" | "date" | "time" | "host" | "url", string>> = {}) => ({
  title: "Office Hours",
  date: "2026-09-15",
  time: "17:00–18:00 UTC",
  host: "",
  url: "",
  ...overrides,
});

describe("buildEventEntry", () => {
  it("keeps only the fields that were filled in", () => {
    assert.deepEqual(buildEventEntry(input()), {
      title: "Office Hours",
      date: "2026-09-15",
      time: "17:00–18:00 UTC",
      location: "Online",
    });
  });

  it("carries host and url through when given", () => {
    const entry = buildEventEntry(input({ host: " Vale ", url: "https://vale.sh/events" }));
    assert.equal(entry.host, "Vale");
    assert.equal(entry.url, "https://vale.sh/events");
  });
});

describe("validateEventEntry", () => {
  it("accepts a well-formed entry", () => {
    validateEventEntry(buildEventEntry(input()), [], 60);
  });

  it("rejects a time the sync could not read", () => {
    assert.throws(
      () => validateEventEntry(buildEventEntry(input({ time: "5pm my time" })), [], 60),
      EventValidationError,
    );
  });

  it("rejects a non-https link", () => {
    assert.throws(
      () => validateEventEntry(buildEventEntry(input({ url: "http://x.example" })), [], 60),
      EventValidationError,
    );
  });

  it("rejects duplicates by url, and by title and date", () => {
    const existing = [{ title: "office hours", date: "2026-09-15", url: "https://a.example" }];

    assert.throws(() => validateEventEntry(buildEventEntry(input()), existing, 60), EventValidationError);
    assert.throws(
      () =>
        validateEventEntry(
          buildEventEntry(input({ title: "Different", url: "https://a.example" })),
          existing,
          60,
        ),
      EventValidationError,
    );
  });
});

describe("insertEvent and serializeEvents", () => {
  it("keeps the file in date order with the file's own style", () => {
    const existing = parseEventList('[{"title": "Later", "date": "2026-12-01"}]');
    const merged = insertEvent(existing, buildEventEntry(input()));

    assert.deepEqual(
      merged.map((event) => event.title),
      ["Office Hours", "Later"],
    );
    const serialized = serializeEvents(merged);
    assert.ok(serialized.startsWith("[\n\t{"));
    assert.ok(serialized.endsWith("\n"));
  });

  it("refuses a file that is not a JSON array", () => {
    assert.throws(() => parseEventList("{}"), EventValidationError);
    assert.throws(() => parseEventList("nonsense"), EventValidationError);
  });
});
