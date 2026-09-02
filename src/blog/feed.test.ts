import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseFeed } from "./feed.js";

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
	<channel>
		<title>The Vale blog</title>
		<link>https://vale.sh/blog</link>
		<item>
			<title>Vale &amp; the OpenAPI Specification</title>
			<link>https://vale.sh/blog/openapi</link>
			<guid isPermaLink="true">https://vale.sh/blog/openapi</guid>
			<description>Lint the prose in a structured file, with errors at their exact location.</description>
			<pubDate>Fri, 13 Mar 2026 00:00:00 GMT</pubDate>
		</item>
		<item>
			<title><![CDATA[Voices <em>and</em> tone]]></title>
			<link>https://vale.sh/blog/voices</link>
			<pubDate>not a date</pubDate>
		</item>
		<item>
			<title>No link, no post</title>
		</item>
	</channel>
</rss>
`;

describe("parseFeed", () => {
  const posts = parseFeed(FEED);

  it("reads title, link, guid, description, and date", () => {
    const [post] = posts;
    assert.equal(post?.title, "Vale & the OpenAPI Specification");
    assert.equal(post?.url, "https://vale.sh/blog/openapi");
    assert.equal(post?.guid, "https://vale.sh/blog/openapi");
    assert.equal(post?.description, "Lint the prose in a structured file, with errors at their exact location.");
    assert.equal(post?.publishedAt?.toISOString(), "2026-03-13T00:00:00.000Z");
  });

  it("unwraps CDATA, falls back to the link as guid, and keeps a post with a bad date", () => {
    const post = posts[1];
    assert.equal(post?.title, "Voices <em>and</em> tone");
    assert.equal(post?.guid, "https://vale.sh/blog/voices");
    assert.equal(post?.description, null);
    assert.equal(post?.publishedAt, null);
  });

  it("skips an item with nothing to link to", () => {
    assert.equal(posts.length, 2);
  });

  it("decodes numeric and named entities", () => {
    const [post] = parseFeed("<item><title>A &#8212; B &#x27;C&#x27; &quot;D&quot;</title><link>https://x</link></item>");
    assert.equal(post?.title, "A — B 'C' \"D\"");
  });

  it("returns nothing for a document without items", () => {
    assert.deepEqual(parseFeed("<rss><channel></channel></rss>"), []);
  });
});
