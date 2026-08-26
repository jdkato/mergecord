import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { firstUrl, slug, suggestContext } from "./showcase.js";

describe("firstUrl", () => {
  it("finds the first https link in a message", () => {
    assert.equal(
      firstUrl("We use Vale, see https://github.com/acme/docs for our config"),
      "https://github.com/acme/docs",
    );
  });

  it("drops trailing sentence punctuation", () => {
    assert.equal(firstUrl("Config at https://acme.example/docs."), "https://acme.example/docs");
    assert.equal(firstUrl("See https://acme.example/a,"), "https://acme.example/a");
  });

  it("does not pick up markdown or angle bracket wrappers", () => {
    assert.equal(firstUrl("<https://acme.example/a>"), "https://acme.example/a");
    assert.equal(firstUrl("[docs](https://acme.example/a)"), "https://acme.example/a");
  });

  it("returns null when there is no https link", () => {
    assert.equal(firstUrl("no links here"), null);
    // The site requires https, so an http link is not a usable suggestion.
    assert.equal(firstUrl("http://insecure.example"), null);
  });
});

describe("suggestContext", () => {
  it("takes the opening sentence", () => {
    assert.equal(
      suggestContext("We lint our docs with Vale. We also use it in CI."),
      "We lint our docs with Vale.",
    );
  });

  it("adds punctuation, since the site requires a complete sentence", () => {
    assert.equal(suggestContext("We lint our docs with Vale"), "We lint our docs with Vale.");
  });

  it("collapses whitespace and drops code blocks", () => {
    const content = "We use Vale.\n```ini\nStylesPath = styles\n```\nIt is great.";
    assert.equal(suggestContext(content), "We use Vale.");
  });

  it("truncates a long opening sentence on a word boundary", () => {
    const result = suggestContext(`${"word ".repeat(80)}end`, 50);

    assert.ok(result.length <= 51, result);
    assert.ok(result.endsWith("…"), result);
  });

  it("returns an empty string for an empty message", () => {
    assert.equal(suggestContext("   \n  "), "");
    assert.equal(suggestContext("```only code```"), "");
  });
});

describe("slug", () => {
  it("makes a branch-safe name", () => {
    assert.equal(slug("Amazon Web Services"), "amazon-web-services");
    assert.equal(slug("Grafana Labs"), "grafana-labs");
  });

  it("strips punctuation and collapses separators", () => {
    assert.equal(slug("Acme, Inc."), "acme-inc");
    assert.equal(slug("  --Acme--  "), "acme");
  });

  it("falls back rather than producing an empty branch name", () => {
    assert.equal(slug("!!!"), "adopter");
    assert.equal(slug(""), "adopter");
  });
});
