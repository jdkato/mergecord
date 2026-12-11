import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseConfig } from "../config/load.js";
import { selectSpotlight, summarizeSponsors } from "../sponsors/service.js";
import type { SponsorshipRecord } from "../store/types.js";
import {
  blogPostView,
  leadingImage,
  htmlToMarkdown,
  linkifyReleaseNotes,
  parseWelcome,
  releaseEmbed,
  releaseTitle,
  releaseView,
  sponsorsEmbed,
  waveLabel,
  welcomeView,
} from "./embeds.js";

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

describe("linkifyReleaseNotes", () => {
  const url = "https://github.com/vale-cli/vale";

  it("links issue references and leading commit hashes", () => {
    assert.equal(
      linkifyReleaseNotes("- 405a7dab fix: strip delimiters (#1151)", "vale-cli", "vale"),
      `- [\`405a7da\`](${url}/commit/405a7dab) fix: strip delimiters ([#1151](${url}/issues/1151))`,
    );
  });

  it("leaves code spans and hex-looking words alone", () => {
    assert.equal(
      linkifyReleaseNotes("run `vale #1 --foo`", "vale-cli", "vale"),
      "run `vale #1 --foo`",
    );
    assert.equal(linkifyReleaseNotes("deadbeef cafe", "vale-cli", "vale"), "deadbeef cafe");
  });

  it("links @mentions, but not emails, URLs, or links already written", () => {
    assert.equal(
      linkifyReleaseNotes("Bring back features by @ChrisChinchilla in https://github.com/ChrisChinchilla/vale-vscode/pull/9", "vale-cli", "vale"),
      "Bring back features by [@ChrisChinchilla](https://github.com/ChrisChinchilla) in [ChrisChinchilla/vale-vscode#9](https://github.com/ChrisChinchilla/vale-vscode/pull/9)",
    );
    assert.equal(linkifyReleaseNotes("mail joe@example.org", "vale-cli", "vale"), "mail joe@example.org");
    assert.equal(linkifyReleaseNotes("see [@jdkato](https://x) and @@odd", "vale-cli", "vale"), "see [@jdkato](https://x) and @@odd");
    assert.equal(linkifyReleaseNotes("@a-b-c: hi", "vale-cli", "vale"), "[@a-b-c](https://github.com/a-b-c): hi");
    assert.equal(linkifyReleaseNotes("install @vale-cli/vale", "vale-cli", "vale"), "install @vale-cli/vale");
  });

  it("shortens bare GitHub URLs the way GitHub renders them", () => {
    const repo = "ChrisChinchilla/vale-vscode";
    assert.equal(
      linkifyReleaseNotes("by @jdkato in https://github.com/ChrisChinchilla/vale-vscode/pull/115", "vale-cli", repo),
      "by [@jdkato](https://github.com/jdkato) in [#115](https://github.com/ChrisChinchilla/vale-vscode/pull/115)",
    );
    assert.equal(
      linkifyReleaseNotes("**Full Changelog**: https://github.com/ChrisChinchilla/vale-vscode/compare/v1.1.0...v1.1.1", "vale-cli", repo),
      "**Full Changelog**: [v1.1.0...v1.1.1](https://github.com/ChrisChinchilla/vale-vscode/compare/v1.1.0...v1.1.1)",
    );
    assert.equal(
      linkifyReleaseNotes("see https://github.com/vale-cli/vale/issues/12, then https://github.com/vale-cli/vale/commit/405a7dab9.", "vale-cli", repo),
      "see [vale-cli/vale#12](https://github.com/vale-cli/vale/issues/12), then [`405a7da`](https://github.com/vale-cli/vale/commit/405a7dab9).",
    );
    assert.equal(
      linkifyReleaseNotes("needs https://github.com/vale-cli/vale/releases/tag/v3.21.0", "vale-cli", "vale"),
      "needs [v3.21.0](https://github.com/vale-cli/vale/releases/tag/v3.21.0)",
    );
  });

  it("leaves URLs that are already link targets, wrapped, or not references", () => {
    const written = "[this](https://github.com/vale-cli/vale/pull/1) <https://github.com/vale-cli/vale/pull/2> https://github.com/vale-cli/vale/tree/main";
    assert.equal(linkifyReleaseNotes(written, "vale-cli", "vale"), written);
  });

  it("resolves references against a qualified third-party repository", () => {
    assert.equal(
      linkifyReleaseNotes("fixes #9", "vale-cli", "ChrisChinchilla/vale-vscode"),
      "fixes [#9](https://github.com/ChrisChinchilla/vale-vscode/issues/9)",
    );
  });

  it("does not link mid-sentence hex or anchors", () => {
    assert.equal(
      linkifyReleaseNotes("see color #ff0000 maybe", "vale-cli", "vale"),
      "see color #ff0000 maybe",
    );
  });
});

describe("parseWelcome", () => {
  it("finds the newcomer and the wavers", () => {
    const texts = [
      "Welcome, <@123>! This server is where Vale gets built and talked about.",
      "-# 👋 [ava](https://discord.com/users/456), [Bo](https://discord.com/users/789)",
    ];

    assert.deepEqual(parseWelcome(texts), {
      mention: "<@123>",
      wavers: [
        { id: "456", name: "ava" },
        { id: "789", name: "Bo" },
      ],
    });
  });

  it("still reads a card written before waves were links", () => {
    const texts = ["Welcome, <@123>! Hi.", "-# 👋 <@456> <@789>"];

    assert.deepEqual(parseWelcome(texts).wavers, [
      { id: "456", name: null },
      { id: "789", name: null },
    ]);
  });

  it("handles a card nobody has waved on yet", () => {
    assert.deepEqual(parseWelcome(["Welcome, <@123>! Hi."]), { mention: "<@123>", wavers: [] });
  });

  it("returns null for a message that is not a welcome", () => {
    assert.deepEqual(parseWelcome(["## 📦 New package"]), { mention: null, wavers: [] });
  });
});

describe("the welcome card", () => {
  const config = parseConfig(`
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
`);

  /** The text of every text display on a card, as a click would read them. */
  const texts = (view: ReturnType<typeof welcomeView>): string[] =>
    JSON.parse(JSON.stringify(view.toJSON()))
      .components.filter((child: { type: number }) => child.type === 10)
      .map((child: { content: string }) => child.content);

  it("names a waver without mentioning them", () => {
    const [, waveLine] = texts(welcomeView(config, "<@123>", [{ id: "456", name: "ava" }]));

    // A mention here would flag the card as a ping for everyone who waved.
    assert.equal(waveLine, "-# 👋 [ava](https://discord.com/users/456)");
    assert.doesNotMatch(waveLine ?? "", /<@456>/);
  });

  it("survives a round trip, so the next click sees the same wavers", () => {
    const wavers = [
      { id: "456", name: "ava" },
      { id: "789", name: "Bo" },
    ];

    assert.deepEqual(parseWelcome(texts(welcomeView(config, "<@123>", wavers))).wavers, wavers);
  });

  it("still greets the newcomer by mention, which is the one ping worth sending", () => {
    const [greeting] = texts(welcomeView(config, "<@123>", []));
    assert.match(greeting ?? "", /^Welcome, <@123> —/);
  });

  it("drops the wave line once the last wave is taken back", () => {
    assert.equal(texts(welcomeView(config, "<@123>", [])).length, 1);
  });
});

describe("the blog card", () => {
  const config = parseConfig(
    `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
`,
    {},
  );
  const post = { title: "Linting commit messages", url: "https://vale.sh/blog/commits", description: "Subject, body, trailers." };
  const types = (view: ReturnType<typeof blogPostView>): number[] =>
    (view.toJSON().components as { type: number }[]).map((c) => c.type);

  it("shows the banner at full width between the summary and the footer", () => {
    const json = blogPostView(config, { ...post, imageUrl: "https://vale.sh/blog/og/commits.png" }).toJSON();
    assert.deepEqual(types(blogPostView(config, { ...post, imageUrl: "https://vale.sh/blog/og/commits.png" })), [10, 12, 10]);
    assert.match(JSON.stringify(json), /blog\/og\/commits\.png/);
  });

  it("is text only when the feed carries no image", () => {
    assert.deepEqual(types(blogPostView(config, { ...post, imageUrl: null })), [10, 10]);
  });
});

describe("waveLabel", () => {
  it("strips what would break the link carrying it", () => {
    assert.equal(waveLabel("[ava]"), "ava");
    assert.equal(waveLabel("a\\b"), "ab");
    assert.equal(waveLabel("  spaced   out\n "), "spaced out");
  });

  it("falls back rather than rendering an empty link", () => {
    assert.equal(waveLabel("[]"), "Someone");
  });
});

describe("sponsorsEmbed", () => {
  const config = (extra = "") =>
    parseConfig(`
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
${extra}
`);

  const sponsorship = (over: Partial<SponsorshipRecord>): SponsorshipRecord => ({
    provider: "github_sponsors",
    providerAccountId: "acct",
    githubLogin: "napcs",
    handle: "napcs",
    displayName: null,
    isPublic: true,
    monthlyAmountCents: 500,
    active: true,
    updatedAt: new Date(),
    ...over,
  });

  const openCollective = sponsorship({
    provider: "open_collective",
    providerAccountId: "oc-david",
    githubLogin: null,
    handle: "user-faec2777",
    displayName: "David O'Brien",
    monthlyAmountCents: 1_000,
  });

  it("names Open Collective backers alongside GitHub sponsors", () => {
    const embed = sponsorsEmbed(config(), summarizeSponsors([sponsorship({}), openCollective])).toJSON();

    assert.match(embed.description ?? "", /\*\*2\*\* people and organizations/);
    assert.match(embed.description ?? "", /1 through GitHub Sponsors · 1 through Open Collective/);
    assert.match(embed.fields?.[0]?.value ?? "", /\[David O'Brien\]\(https:\/\/opencollective\.com\/user-faec2777\)/);
    assert.match(embed.fields?.[0]?.value ?? "", /\[@napcs\]\(https:\/\/github\.com\/napcs\)/);
  });

  it("accounts for private sponsors instead of leaving the count unexplained", () => {
    const embed = sponsorsEmbed(
      config(),
      summarizeSponsors([sponsorship({}), sponsorship({ providerAccountId: "b", githubLogin: "quiet", isPublic: false })]),
    ).toJSON();

    assert.match(embed.description ?? "", /\*\*2\*\* people and organizations/);
    assert.match(embed.description ?? "", /One gives privately and is not named here\./);
    assert.doesNotMatch(embed.fields?.[0]?.value ?? "", /quiet/);
  });

  it("gives a spotlighted sponsor its own line, and does not repeat them in the list", () => {
    const settings = "sponsors:\n  page_url: https://vale.sh/sponsor\n  spotlight:\n    notes:\n      user-faec2777: Writes the docs Vale checks";
    const summary = summarizeSponsors([sponsorship({}), openCollective]);
    const embed = sponsorsEmbed(
      config(settings),
      summary,
      selectSpotlight(config(settings), summary.named),
    ).toJSON();

    assert.equal(embed.url, "https://vale.sh/sponsor");
    assert.equal(embed.fields?.[0]?.name, "Sponsor spotlight");
    assert.match(embed.fields?.[0]?.value ?? "", /\*\*David O'Brien\*\*.+ — Writes the docs Vale checks/);
    assert.equal(embed.fields?.[1]?.name, "Also supporting");
    assert.doesNotMatch(embed.fields?.[1]?.value ?? "", /David/);
  });

  it("shows what a spotlighted sponsor gives only where amounts are public", () => {
    const withThreshold = "sponsors:\n  spotlight:\n    minimum_monthly: 5";
    const summary = summarizeSponsors([openCollective]);

    const private_ = sponsorsEmbed(
      config(withThreshold),
      summary,
      selectSpotlight(config(withThreshold), summary.named),
    ).toJSON();
    assert.doesNotMatch(private_.fields?.[0]?.value ?? "", /\$/);

    const settings = `${withThreshold}\nprivacy:\n  public_sponsor_amounts: true`;
    const shown = sponsorsEmbed(
      config(settings),
      summary,
      selectSpotlight(config(settings), summary.named),
    ).toJSON();
    assert.match(shown.fields?.[0]?.value ?? "", /— \$10 a month/);
  });

  it("counts the sponsors a field cannot hold, rather than cutting through a link", () => {
    const many = Array.from({ length: 60 }, (_, index) =>
      sponsorship({ providerAccountId: `a${index}`, githubLogin: `sponsor-number-${index}` }),
    );

    const value = sponsorsEmbed(config(), summarizeSponsors(many)).toJSON().fields?.[0]?.value ?? "";

    assert.ok(value.length <= 1024);
    assert.match(value, /, and \d+ more$/);
    // Every rendered link is whole.
    assert.equal(value.split("[").length, value.split("](").length);
  });

  it("says so plainly when nobody is sponsoring yet", () => {
    const embed = sponsorsEmbed(config(), summarizeSponsors([])).toJSON();
    assert.equal(
      embed.description,
      "Vale has no recurring sponsors yet.\n\n" +
        "Support Vale: [GitHub Sponsors](https://github.com/sponsors/vale-cli)",
    );
    assert.equal(embed.fields, undefined);
  });
});

describe("leadingImage", () => {
  it("lifts an image that opens the notes and leaves the rest", () => {
    assert.deepEqual(leadingImage("![The banner.](https://vale.sh/blog/og/v.png)\n\n### [Post](https://vale.sh/blog/v)"), {
      image: { alt: "The banner.", url: "https://vale.sh/blog/og/v.png" },
      rest: "### [Post](https://vale.sh/blog/v)",
    });
  });

  it("leaves notes alone when the image is not first or not https", () => {
    const later = "## Changelog\n![x](https://x/y.png)";
    assert.deepEqual(leadingImage(later), { image: null, rest: later });
    assert.equal(leadingImage("![x](http://x/y.png)").image, null);
  });
});

describe("releaseView", () => {
  const config = parseConfig(
    `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
`,
    {},
  );
  const release = {
    repository: "vale",
    tagName: "v3.29.0",
    name: "v3.29.0",
    htmlUrl: "https://github.com/vale-cli/vale/releases/tag/v3.29.0",
    prerelease: false,
    author: null,
    publishedAt: null,
  } as unknown as Parameters<typeof releaseView>[1];
  const types = (view: ReturnType<typeof releaseView>): number[] =>
    (view.toJSON().components as { type: number }[]).map((c) => c.type);

  it("shows a leading image as media under the title, not as Markdown", () => {
    const view = releaseView(config, {
      ...release,
      body: "![The banner.](https://vale.sh/blog/og/v.png)\n\n### [Post](https://vale.sh/blog/v)\n\n## Changelog",
    });
    assert.deepEqual(types(view), [10, 12, 10, 14, 10]);
    const json = JSON.stringify(view.toJSON());
    assert.match(json, /blog\/og\/v\.png/);
    assert.match(json, /The banner\./);
    assert.doesNotMatch(json, /!\[/);
  });

  it("sets a leading image as the embed image too", () => {
    const embed = releaseEmbed(config, { ...release, body: "![b](https://vale.sh/blog/og/v.png)\n\nNotes." }).toJSON();
    assert.equal(embed.image?.url, "https://vale.sh/blog/og/v.png");
    assert.equal(embed.description, "Notes.");
  });

  it("shows a table of posts as links, with their images as media", () => {
    const body = [
      "<!-- notes:start -->",
      "## From the blog",
      "",
      "<table>",
      "<tr>",
      '<td width="220"><a href="https://vale.sh/blog/a"><img src="https://vale.sh/blog/og/a.png" alt="A &amp; B." width="220"></a></td>',
      '<td><a href="https://vale.sh/blog/a"><b>Post A</b></a><br>About <code>a</code>.</td>',
      "</tr>",
      "<tr>",
      '<td width="220"><a href="https://vale.sh/blog/b"><img src="https://vale.sh/blog/og/b.png" alt="B." width="220"></a></td>',
      '<td><a href="https://vale.sh/blog/b"><b>Post B</b></a></td>',
      "</tr>",
      "</table>",
      "<!-- notes:end -->",
      "",
      "## Changelog",
    ].join("\n");
    const { text, images } = htmlToMarkdown(body);
    assert.equal(
      text,
      "## From the blog\n\n[**Post A**](https://vale.sh/blog/a)\nAbout `a`.\n\n[**Post B**](https://vale.sh/blog/b)\n\n## Changelog",
    );
    assert.deepEqual(images, [
      { url: "https://vale.sh/blog/og/a.png", alt: "A & B." },
      { url: "https://vale.sh/blog/og/b.png", alt: "B." },
    ]);

    const view = releaseView(config, { ...release, body });
    assert.deepEqual(types(view), [10, 12, 10, 14, 10]);
    const json = JSON.stringify(view.toJSON());
    assert.match(json, /og\/a\.png/);
    assert.match(json, /og\/b\.png/);
    assert.doesNotMatch(json, /<t[dr]|<img|notes:start/);
  });

  it("names a folded block and leaves HTML in code alone", () => {
    const { text } = htmlToMarkdown("<details>\n<summary>Maintenance (2)</summary>\n\n* a\n* b\n\n</details>\n\nUse `<br>` here.");
    assert.equal(text, "**Maintenance (2)**\n\n* a\n* b\n\nUse `<br>` here.");
  });

  it("is unchanged for notes without one", () => {
    assert.deepEqual(types(releaseView(config, { ...release, body: "## Changelog" })), [10, 10, 14, 10]);
  });
});
