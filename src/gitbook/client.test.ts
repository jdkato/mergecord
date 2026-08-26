import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseResults, publicUrl, type DocsResult } from "./client.js";

const result = (over: Partial<DocsResult> = {}): DocsResult => ({
  title: "Configuration",
  path: "docs/configuration",
  excerpt: null,
  ancestors: [],
  appUrl: "https://app.gitbook.com/o/x/s/y/docs/configuration",
  ...over,
});

describe("publicUrl", () => {
  it("builds a link on the published site when one is configured", () => {
    // The API only returns app URLs, which a community member cannot open.
    assert.equal(
      publicUrl(result(), "https://vale.sh"),
      "https://vale.sh/docs/configuration",
    );
  });

  it("does not double up slashes", () => {
    assert.equal(publicUrl(result(), "https://vale.sh/"), "https://vale.sh/docs/configuration");
    assert.equal(
      publicUrl(result({ path: "/docs/configuration" }), "https://vale.sh"),
      "https://vale.sh/docs/configuration",
    );
  });

  it("falls back to the app URL when no site is configured", () => {
    assert.equal(publicUrl(result(), null), "https://app.gitbook.com/o/x/s/y/docs/configuration");
  });

  it("falls back when the result carries no path", () => {
    assert.equal(
      publicUrl(result({ path: "" }), "https://vale.sh"),
      "https://app.gitbook.com/o/x/s/y/docs/configuration",
    );
  });

  it("returns null when there is nothing to link to at all", () => {
    assert.equal(publicUrl(result({ path: "", appUrl: null }), null), null);
  });
});

describe("parseResults", () => {
  it("prefers a matching section body over the page description", () => {
    const results = parseResults(
      {
        items: [
          {
            title: "Configuration",
            path: "docs/configuration",
            description: "Generic page blurb",
            sections: [{ body: "The actual matching sentence." }],
          },
        ],
      },
      5,
    );

    assert.equal(results[0]?.excerpt, "The actual matching sentence.");
  });

  it("falls back to the description when no section has a body", () => {
    const results = parseResults(
      {
        items: [
          {
            title: "Configuration",
            description: "Generic page blurb",
            sections: [{ body: "   " }],
          },
        ],
      },
      5,
    );

    assert.equal(results[0]?.excerpt, "Generic page blurb");
  });

  it("keeps the ancestor breadcrumb in order", () => {
    const results = parseResults(
      {
        items: [
          {
            title: "Styles",
            ancestors: [{ title: "Guides" }, { title: "Authoring" }],
          },
        ],
      },
      5,
    );

    assert.deepEqual(results[0]?.ancestors, ["Guides", "Authoring"]);
  });

  it("drops entries with no title rather than rendering a blank result", () => {
    const results = parseResults({ items: [{ path: "a" }, { title: "Real", path: "b" }] }, 5);

    assert.equal(results.length, 1);
    assert.equal(results[0]?.title, "Real");
  });

  it("respects the requested limit", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ title: `Page ${i}` }));
    assert.equal(parseResults({ items }, 3).length, 3);
  });

  it("tolerates a response with no items at all", () => {
    assert.deepEqual(parseResults({}, 5), []);
    assert.deepEqual(parseResults({ items: [] }, 5), []);
  });

  it("survives missing optional fields", () => {
    const results = parseResults({ items: [{ title: "Bare" }] }, 5);

    assert.deepEqual(results[0], {
      title: "Bare",
      path: "",
      excerpt: null,
      ancestors: [],
      appUrl: null,
    });
  });
});
