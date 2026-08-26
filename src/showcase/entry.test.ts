import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  buildEntry,
  insertEntry,
  parseAdopters,
  serialize,
  ShowcaseValidationError,
  stripUnknownFields,
  validateEntry,
  type AdopterEntry,
} from "./entry.js";

const CATEGORIES = [
  "Cloud & infrastructure",
  "Community & services",
  "Data & observability",
  "Developer tools",
  "Enterprise",
  "Open source",
];

const valid: AdopterEntry = {
  name: "Example",
  category: "Developer tools",
  context: "Lints its documentation with Vale.",
  url: "https://github.com/example/docs",
  github: "example",
};

const check = (entry: AdopterEntry, existing: AdopterEntry[] = []) =>
  validateEntry(entry, { categories: CATEGORIES, existing });

describe("validateEntry", () => {
  it("accepts a well-formed entry", () => {
    assert.doesNotThrow(() => check(valid));
  });

  it("requires every mandatory field", () => {
    for (const field of ["name", "category", "context", "url"] as const) {
      assert.throws(() => check({ ...valid, [field]: "  " }), ShowcaseValidationError, field);
    }
  });

  it("restricts the category to the configured set", () => {
    assert.throws(() => check({ ...valid, category: "Miscellaneous" }), /must be one of/);
  });

  it("requires the context to read as a sentence", () => {
    // The site's own validator enforces this, so a PR without it fails CI.
    assert.throws(() => check({ ...valid, context: "Uses Vale" }), /complete sentence/);
    assert.doesNotThrow(() => check({ ...valid, context: "Uses Vale!" }));
    assert.doesNotThrow(() => check({ ...valid, context: "Uses Vale?" }));
  });

  it("requires an https URL", () => {
    assert.throws(() => check({ ...valid, url: "http://example.com" }), /https/);
    assert.throws(() => check({ ...valid, url: "example.com" }), /https/);
  });

  it("rejects a duplicate name, case-insensitively", () => {
    assert.throws(() => check(valid, [{ ...valid, url: "https://other.example" }]), /already listed/);
    assert.throws(
      () => check({ ...valid, name: "EXAMPLE" }, [{ ...valid, url: "https://other.example" }]),
      /already listed/,
    );
  });

  it("rejects a duplicate URL even under a different name", () => {
    assert.throws(() => check(valid, [{ ...valid, name: "Something Else" }]), /already listed for another/);
  });

  it("rejects an implausible GitHub account name", () => {
    assert.throws(() => check({ ...valid, github: "not a handle" }), /valid GitHub account/);
    assert.throws(() => check({ ...valid, github: "-leading" }), /valid GitHub account/);
    assert.doesNotThrow(() => check({ ...valid, github: "a11yfred" }));
  });
});

describe("buildEntry", () => {
  it("omits avatar, which the site's sync script fills in", () => {
    // A pull request never has to carry an image.
    const entry = buildEntry({ ...valid, github: "example" });
    assert.equal("avatar" in entry, false);
  });

  it("trims a leading @ from the GitHub account", () => {
    assert.equal(buildEntry({ ...valid, github: "@example" }).github, "example");
  });

  it("omits github entirely when none is given", () => {
    assert.equal("github" in buildEntry({ ...valid, github: null }), false);
    assert.equal("github" in buildEntry({ ...valid, github: "  " }), false);
  });
});

describe("insertEntry", () => {
  const list = (...names: string[]): AdopterEntry[] =>
    names.map((name) => ({ ...valid, name, url: `https://example.com/${name}` }));

  const names = (entries: AdopterEntry[]) => entries.map((entry) => entry.name);

  it("inserts in case-insensitive name order", () => {
    const result = insertEntry(list("Airbyte", "Aiven", "Cloudflare"), { ...valid, name: "Auth0" });
    assert.deepEqual(names(result), ["Airbyte", "Aiven", "Auth0", "Cloudflare"]);
  });

  it("appends when the name sorts last", () => {
    const result = insertEntry(list("Airbyte", "Aiven"), { ...valid, name: "Zulip" });
    assert.deepEqual(names(result), ["Airbyte", "Aiven", "Zulip"]);
  });

  it("prepends when the name sorts first", () => {
    const result = insertEntry(list("Airbyte"), { ...valid, name: "AAA" });
    assert.deepEqual(names(result), ["AAA", "Airbyte"]);
  });

  it("handles an empty list", () => {
    assert.deepEqual(names(insertEntry([], valid)), ["Example"]);
  });

  it("does not mutate the list it was given", () => {
    const original = list("Airbyte");
    insertEntry(original, valid);
    assert.equal(original.length, 1);
  });
});

describe("stripUnknownFields", () => {
  it("drops fields the site's validator would reject", () => {
    const cleaned = stripUnknownFields({ ...valid, discordUser: "someone", notes: "x" });

    assert.equal("discordUser" in cleaned, false);
    assert.equal(cleaned.name, "Example");
  });

  it("drops empty values rather than writing blank keys", () => {
    const cleaned = stripUnknownFields({ ...valid, github: "   " });
    assert.equal("github" in cleaned, false);
  });
});

describe("serialize", () => {
  it("round-trips the real adopters file byte for byte", (t) => {
    // Proves the generated diff is the added entry and nothing else.
    let raw: string;
    try {
      raw = readFileSync("/home/user/vale-cli/vale.sh/src/lib/data/adopters.json", "utf8");
    } catch {
      t.skip("vale-cli/vale.sh is not checked out");
      return;
    }

    assert.equal(serialize(parseAdopters(raw)), raw);
  });

  it("uses tab indentation and ends with a newline", () => {
    const output = serialize([valid]);

    assert.match(output, /^\[\n\t\{\n\t\t"name"/);
    assert.ok(output.endsWith("]\n"));
  });

  it("adds exactly one entry to the real file", (t) => {
    let raw: string;
    try {
      raw = readFileSync("/home/user/vale-cli/vale.sh/src/lib/data/adopters.json", "utf8");
    } catch {
      t.skip("vale-cli/vale.sh is not checked out");
      return;
    }

    const before = parseAdopters(raw);
    const after = serialize(insertEntry(before, valid));

    assert.equal(after.split("\n").length - raw.split("\n").length, 7);
  });
});

describe("parseAdopters", () => {
  it("rejects content that is not a JSON array", () => {
    assert.throws(() => parseAdopters("{}"), /not a JSON array/);
    assert.throws(() => parseAdopters("nonsense"), /not valid JSON/);
  });
});
