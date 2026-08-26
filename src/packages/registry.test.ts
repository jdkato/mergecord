import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { countByOwner, extractRepository, parseEntry, parseRegistry } from "./registry.js";

describe("extractRepository", () => {
  it("reads owner and repo from a release asset URL", () => {
    assert.deepEqual(
      extractRepository(
        "https://github.com/redhat-documentation/vale-at-red-hat/releases/latest/download/AsciiDoc.zip",
      ),
      { owner: "redhat-documentation", repo: "vale-at-red-hat" },
    );
  });

  it("reads a plain repository URL", () => {
    assert.deepEqual(extractRepository("https://github.com/elastic/vale-rules"), {
      owner: "elastic",
      repo: "vale-rules",
    });
  });

  it("strips a .git suffix", () => {
    assert.deepEqual(extractRepository("https://github.com/a/b.git"), { owner: "a", repo: "b" });
  });

  it("reads the owner from a GitHub Pages homepage", () => {
    assert.deepEqual(
      extractRepository("https://redhat-documentation.github.io/vale-at-red-hat/index.html#asciidoc"),
      { owner: "redhat-documentation", repo: "vale-at-red-hat" },
    );
  });

  it("returns null for a non-GitHub host", () => {
    assert.equal(extractRepository("https://vale.sh/docs"), null);
    assert.equal(extractRepository("https://gitlab.com/a/b"), null);
  });

  it("returns null for a URL with no repository in it", () => {
    assert.equal(extractRepository("https://github.com/errata-ai"), null);
    assert.equal(extractRepository("https://github.com"), null);
  });

  it("returns null rather than throwing on junk", () => {
    assert.equal(extractRepository("not a url"), null);
    assert.equal(extractRepository(null), null);
    assert.equal(extractRepository(undefined), null);
  });
});

describe("parseEntry", () => {
  const entry = {
    name: "Google",
    description: "A Vale-compatible implementation of the Google Developer Documentation Style Guide.",
    homepage: "https://github.com/errata-ai/Google",
    url: "https://github.com/errata-ai/Google/releases/latest/download/Google.zip",
    tags: ["style"],
  };

  it("narrows a well-formed entry", () => {
    const parsed = parseEntry(entry);

    assert.equal(parsed?.name, "Google");
    assert.equal(parsed?.owner, "errata-ai");
    assert.equal(parsed?.repository, "errata-ai/Google");
    assert.deepEqual(parsed?.tags, ["style"]);
  });

  it("prefers the release URL over the homepage for ownership", () => {
    // A homepage can be a docs site belonging to someone else entirely.
    const parsed = parseEntry({
      ...entry,
      homepage: "https://redhat-documentation.github.io/vale-at-red-hat/",
    });

    assert.equal(parsed?.owner, "errata-ai");
  });

  it("falls back to the homepage when there is no usable URL", () => {
    const parsed = parseEntry({ ...entry, url: null });
    assert.equal(parsed?.owner, "errata-ai");
  });

  it("keeps an entry whose ownership cannot be determined", () => {
    const parsed = parseEntry({ ...entry, url: null, homepage: "https://example.com" });

    assert.equal(parsed?.name, "Google");
    assert.equal(parsed?.owner, null);
  });

  it("rejects an entry with no name", () => {
    assert.equal(parseEntry({ ...entry, name: "" }), null);
    assert.equal(parseEntry({ ...entry, name: undefined }), null);
    assert.equal(parseEntry(null), null);
    assert.equal(parseEntry("string"), null);
  });

  it("drops non-string tags rather than rendering them", () => {
    const parsed = parseEntry({ ...entry, tags: ["style", 42, "", null] });
    assert.deepEqual(parsed?.tags, ["style"]);
  });
});

describe("parseRegistry", () => {
  it("accepts a bare array and sorts by name", () => {
    const entries = parseRegistry([
      { name: "Zeta", url: "https://github.com/a/z" },
      { name: "Alpha", url: "https://github.com/a/a" },
    ]);

    assert.deepEqual(
      entries.map((entry) => entry.name),
      ["Alpha", "Zeta"],
    );
  });

  it("accepts an object wrapping a packages array", () => {
    const entries = parseRegistry({ packages: [{ name: "Alpha", url: "https://github.com/a/a" }] });
    assert.equal(entries.length, 1);
  });

  it("rejects a shape it cannot read", () => {
    assert.throws(() => parseRegistry({ nope: true }), /neither an array/);
    assert.throws(() => parseRegistry("string"), /neither an array/);
  });

  it("skips malformed entries without discarding the rest", () => {
    const entries = parseRegistry([{ name: "Good", url: "https://github.com/a/b" }, null, { nope: 1 }]);
    assert.equal(entries.length, 1);
  });
});

describe("countByOwner", () => {
  const entries = parseRegistry([
    { name: "AsciiDoc", url: "https://github.com/redhat-documentation/vale-at-red-hat/releases/latest/download/a.zip" },
    { name: "RedHat", url: "https://github.com/redhat-documentation/vale-at-red-hat/releases/latest/download/b.zip" },
    { name: "Google", url: "https://github.com/errata-ai/Google/releases/latest/download/c.zip" },
    { name: "Orphan", homepage: "https://example.com" },
  ]);

  it("counts packages rather than repositories", () => {
    // One repository can publish several packages.
    assert.equal(countByOwner(entries).get("redhat-documentation"), 2);
  });

  it("lowercases owners for matching against identity links", () => {
    const mixed = parseRegistry([{ name: "A", url: "https://github.com/Errata-AI/Google" }]);
    assert.equal(mixed.length > 0 && countByOwner(mixed).get("errata-ai"), 1);
  });

  it("excludes the configured owners", () => {
    // The project's own organization publishes most of its packages, and the
    // role is meant to recognize the wider ecosystem.
    const counts = countByOwner(entries, ["errata-ai"]);

    assert.equal(counts.has("errata-ai"), false);
    assert.equal(counts.get("redhat-documentation"), 2);
  });

  it("ignores entries with no determinable owner", () => {
    assert.equal(countByOwner(entries).has(""), false);
    assert.equal([...countByOwner(entries).keys()].length, 2);
  });
});

describe("the real Vale registry", () => {
  // Parsing the actual published registry, so a change in its shape is caught
  // here rather than in production.
  const path = "/home/user/vale-cli/packages/library.json";

  it("parses every entry and finds an owner for each", (t) => {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      t.skip("vale-cli/packages is not checked out");
      return;
    }

    const entries = parseRegistry(JSON.parse(raw));

    assert.ok(entries.length >= 16, `expected the full registry, got ${entries.length}`);
    assert.deepEqual(
      entries.filter((entry) => !entry.owner).map((entry) => entry.name),
      [],
      "every published package should resolve to a GitHub owner",
    );

    // errata-ai publishes most of them; excluding it is what leaves the
    // genuinely external maintainers.
    const external = countByOwner(entries, ["errata-ai", "vale-cli"]);
    assert.ok(external.size >= 4, `expected several external owners, got ${external.size}`);
  });
});
