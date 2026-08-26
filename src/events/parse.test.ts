import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { EventParseError, parseEvent, parseEventWindow, parseEvents } from "./parse.js";

const iso = (date: Date) => date.toISOString();

describe("parseEventWindow", () => {
  it("reads the en-dash range format a project actually uses", () => {
    // Exactly the shape in vale.sh's events.json.
    const window = parseEventWindow("2026-08-04", "01:00–03:00 UTC");

    assert.equal(iso(window.start), "2026-08-04T01:00:00.000Z");
    assert.equal(iso(window.end), "2026-08-04T03:00:00.000Z");
  });

  it("accepts the other separators the same field tends to collect", () => {
    for (const time of ["01:00-03:00 UTC", "01:00 — 03:00 UTC", "01:00 to 03:00 UTC"]) {
      const window = parseEventWindow("2026-08-04", time);
      assert.equal(iso(window.end), "2026-08-04T03:00:00.000Z", time);
    }
  });

  it("treats an end at or before the start as running past midnight", () => {
    const window = parseEventWindow("2026-08-04", "23:00–01:00 UTC");

    assert.equal(iso(window.start), "2026-08-04T23:00:00.000Z");
    assert.equal(iso(window.end), "2026-08-05T01:00:00.000Z");
  });

  it("gives a single start time the default duration, since Discord needs an end", () => {
    const window = parseEventWindow("2026-08-04", "14:00 UTC", 90);

    assert.equal(iso(window.start), "2026-08-04T14:00:00.000Z");
    assert.equal(iso(window.end), "2026-08-04T15:30:00.000Z");
  });

  it("handles midnight, which is zero milliseconds past midnight", () => {
    // Guards a falsy-zero check: 00:00 is a real time, not a parse failure.
    assert.equal(iso(parseEventWindow("2026-08-04", "00:00–02:00 UTC").start), "2026-08-04T00:00:00.000Z");
    assert.equal(iso(parseEventWindow("2026-08-04", "12:00 am UTC").start), "2026-08-04T00:00:00.000Z");
  });

  it("understands a 12-hour clock", () => {
    assert.equal(iso(parseEventWindow("2026-08-04", "2:00 pm UTC").start), "2026-08-04T14:00:00.000Z");
    assert.equal(iso(parseEventWindow("2026-08-04", "12:00 am UTC").start), "2026-08-04T00:00:00.000Z");
    assert.equal(iso(parseEventWindow("2026-08-04", "12:00 pm UTC").start), "2026-08-04T12:00:00.000Z");
  });

  it("falls back to the start of the day when there is no time", () => {
    const window = parseEventWindow("2026-08-04", null, 60);

    assert.equal(iso(window.start), "2026-08-04T00:00:00.000Z");
    assert.equal(iso(window.end), "2026-08-04T01:00:00.000Z");
  });

  it("refuses a non-UTC zone rather than guessing an offset", () => {
    // An event announced an hour off is worse than one that is skipped.
    for (const time of ["01:00–03:00 PST", "09:00 CET", "09:00 UTC+2"]) {
      assert.throws(() => parseEventWindow("2026-08-04", time), EventParseError, time);
    }
  });

  it("accepts the labels that do mean UTC", () => {
    for (const time of ["01:00 UTC", "01:00 GMT", "01:00 Z", "01:00 (UTC)", "01:00"]) {
      assert.equal(iso(parseEventWindow("2026-08-04", time).start), "2026-08-04T01:00:00.000Z", time);
    }
  });

  it("rejects a date that is not real", () => {
    // Date.UTC would silently roll these over into a different day.
    assert.throws(() => parseEventWindow("2026-13-01", "01:00 UTC"), /not a real date/);
    assert.throws(() => parseEventWindow("2026-02-30", "01:00 UTC"), /not a real date/);
    assert.throws(() => parseEventWindow("04-08-2026", "01:00 UTC"), /Expected a date/);
  });

  it("rejects an unreadable clock rather than inventing one", () => {
    for (const time of ["25:00 UTC", "01:70 UTC", "half past two UTC", "13:00 pm UTC"]) {
      assert.throws(() => parseEventWindow("2026-08-04", time), EventParseError, time);
    }
  });
});

describe("parseEventWindow: multi-day entries", () => {
  it("runs from the first day's start to the last day's end", () => {
    // A conference listing a daily window is one continuous block in Discord.
    const window = parseEventWindow("2026-09-01", "09:00–17:00 UTC", 60, "2026-09-03");

    assert.equal(iso(window.start), "2026-09-01T09:00:00.000Z");
    assert.equal(iso(window.end), "2026-09-03T17:00:00.000Z");
  });

  it("covers whole days when no time is given", () => {
    const window = parseEventWindow("2026-09-01", null, 60, "2026-09-03");

    assert.equal(iso(window.start), "2026-09-01T00:00:00.000Z");
    assert.equal(window.end.toISOString().slice(0, 10), "2026-09-03");
    assert.ok(window.end.getTime() > window.start.getTime());
  });

  it("uses the default duration on the final day when only a start is given", () => {
    const window = parseEventWindow("2026-09-01", "09:00 UTC", 90, "2026-09-02");
    assert.equal(iso(window.end), "2026-09-02T10:30:00.000Z");
  });

  it("treats an end date equal to the start date as a single day", () => {
    const window = parseEventWindow("2026-09-01", "09:00–17:00 UTC", 60, "2026-09-01");
    assert.equal(iso(window.end), "2026-09-01T17:00:00.000Z");
  });

  it("rejects an end date before the start date", () => {
    assert.throws(
      () => parseEventWindow("2026-09-03", "09:00 UTC", 60, "2026-09-01"),
      /is before/,
    );
  });

  it("is unaffected by an absent or blank end date", () => {
    for (const endDate of [null, undefined, "  "]) {
      const window = parseEventWindow("2026-09-01", "09:00–17:00 UTC", 60, endDate);
      assert.equal(iso(window.end), "2026-09-01T17:00:00.000Z");
    }
  });
});

describe("parseEvent", () => {
  const entry = {
    title: "Social Coworking and Office Hours: Vale and Text Linting",
    host: "rOpenSci",
    date: "2026-08-04",
    time: "01:00–03:00 UTC",
    location: "Online",
    url: "https://ropensci.org/events/coworking-2026-08/",
  };

  it("reads the real published entry", () => {
    const event = parseEvent(entry);

    assert.equal(event.title, entry.title);
    assert.equal(event.host, "rOpenSci");
    assert.equal(iso(event.window.start), "2026-08-04T01:00:00.000Z");
  });

  it("keys on the URL, so a retitled event is still the same event", () => {
    const renamed = parseEvent({ ...entry, title: "Renamed" });
    assert.equal(renamed.key, parseEvent(entry).key);
  });

  it("falls back to title and date when there is no URL", () => {
    assert.equal(parseEvent({ ...entry, url: null }).key, `${entry.title}|${entry.date}`);
  });

  it("honours a multi-day entry's endDate", () => {
    const event = parseEvent({ ...entry, date: "2026-09-01", endDate: "2026-09-03" });
    assert.equal(iso(event.window.end).slice(0, 10), "2026-09-03");
  });

  it("requires a title and a date", () => {
    assert.throws(() => parseEvent({ ...entry, title: "" }), /no title/);
    assert.throws(() => parseEvent({ ...entry, date: "" }), /no date/);
    assert.throws(() => parseEvent(null), /not an object/);
  });
});

describe("parseEvents", () => {
  const good = { title: "Good", date: "2026-08-04", time: "01:00 UTC" };

  it("keeps readable entries and reports the rest instead of failing", () => {
    const { events, skipped } = parseEvents([
      good,
      { title: "Bad zone", date: "2026-08-04", time: "01:00 PST" },
      { title: "No date" },
    ]);

    assert.deepEqual(events.map((event) => event.title), ["Good"]);
    assert.equal(skipped.length, 2);
    assert.match(skipped[0]!.reason, /UTC/);
  });

  it("sorts by start time", () => {
    const { events } = parseEvents([
      { title: "Later", date: "2026-09-01", time: "01:00 UTC" },
      { title: "Sooner", date: "2026-08-04", time: "01:00 UTC" },
    ]);

    assert.deepEqual(events.map((event) => event.title), ["Sooner", "Later"]);
  });

  it("accepts an object wrapping an events array", () => {
    assert.equal(parseEvents({ events: [good] }).events.length, 1);
  });

  it("rejects a shape it cannot read", () => {
    assert.throws(() => parseEvents({ nope: 1 }), /neither an array/);
  });
});

describe("the real Vale event list", () => {
  const path = "/home/user/vale-cli/vale.sh/src/lib/data/events.json";

  it("parses every published entry", (t) => {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      t.skip("vale-cli/vale.sh is not checked out");
      return;
    }

    const { events, skipped } = parseEvents(JSON.parse(raw));

    assert.deepEqual(skipped, [], "every published event should be readable");
    assert.ok(events.length >= 1);
  });
});
