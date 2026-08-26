import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cleanSnippet, parseHits } from "./client.js";

describe("parseHits", () => {
  const hit = (levels: (string | null)[], url = "https://docs.example/page", content: string | null = null) => ({
    url,
    content,
    hierarchy: Object.fromEntries(levels.map((value, index) => [`lvl${index}`, value])),
  });

  it("uses the deepest heading as the title and the rest as breadcrumb", () => {
    const [result] = parseHits([hit(["Keys", "Vocabularies", "Spelling"])], 5);

    assert.equal(result!.title, "Spelling");
    assert.deepEqual(result!.ancestors, ["Keys", "Vocabularies"]);
  });

  it("skips null levels in the ladder", () => {
    const [result] = parseHits([hit(["Guides", null, "FAQ"])], 5);

    assert.equal(result!.title, "FAQ");
    assert.deepEqual(result!.ancestors, ["Guides"]);
  });

  it("carries the hit URL and derives the path from it", () => {
    const [result] = parseHits([hit(["Page"], "https://docs.example/guides/faq#section")], 5);

    assert.equal(result!.appUrl, "https://docs.example/guides/faq#section");
    assert.equal(result!.path, "guides/faq");
  });

  it("keeps the section text as the excerpt when present", () => {
    const [result] = parseHits([hit(["Page"], "https://docs.example/p", "  matching text  ")], 5);

    assert.equal(result!.excerpt, "matching text");
    assert.equal(parseHits([hit(["Page"])], 5)[0]!.excerpt, null);
  });

  it("drops hits with no URL or no headings at all", () => {
    assert.deepEqual(parseHits([{ content: "orphan" }, hit([null, null])], 5), []);
  });

  it("stops at the limit", () => {
    const hits = Array.from({ length: 10 }, (_, i) => hit([`Page ${i}`], `https://docs.example/${i}`));
    assert.equal(parseHits(hits, 3).length, 3);
  });
});

describe("cleanSnippet", () => {
  it("turns highlighted matches into bold and unescapes entities", () => {
    assert.equal(
      cleanSnippet("Use the <em>action</em> key &amp; restart"),
      "Use the **action** key & restart",
    );
  });

  it("keeps DocSearch highlight spans as bold", () => {
    assert.equal(
      cleanSnippet('An <span class="algolia-docsearch-suggestion--highlight">action</span> runs'),
      "An **action** runs",
    );
  });

  it("drops any other markup and empty results", () => {
    assert.equal(cleanSnippet("<span>text</span>"), "text");
    assert.equal(cleanSnippet("  "), null);
    assert.equal(cleanSnippet(null), null);
    assert.equal(cleanSnippet(undefined), null);
  });
});
