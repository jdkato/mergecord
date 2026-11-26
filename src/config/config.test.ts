import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { interpolate, parseConfig, loadConfig } from "./load.js";
import { ConfigError } from "./schema.js";

const MINIMAL = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
    - vale-ls
discord:
  guild_id: "123456789"
`;

/** A project that also tracks an ecosystem repository outside its org. */
const WITH_EXTERNAL = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
  external_repositories:
    - redhat-documentation/vale-at-red-hat
discord:
  guild_id: "1"
roles:
  ecosystem:
    name: Ecosystem
    github:
      merged_pr: true
      repositories:
        - redhat-documentation/vale-at-red-hat
`;

describe("interpolate", () => {
  it("expands environment references", () => {
    assert.equal(interpolate("guild_id: ${GUILD}", { GUILD: "42" }), "guild_id: 42");
  });

  it("falls back when a default is supplied", () => {
    assert.equal(interpolate("slug: ${SLUG:-vale}", {}), "slug: vale");
  });

  it("treats an empty environment variable as unset", () => {
    assert.equal(interpolate("slug: ${SLUG:-vale}", { SLUG: "" }), "slug: vale");
  });

  it("fails loudly when a reference cannot be resolved", () => {
    assert.throws(() => interpolate("token: ${MISSING}", {}), ConfigError);
  });
});

describe("interpolation boundaries", () => {
  it("ignores a reference written inside a YAML comment", () => {
    const source = `${MINIMAL}
# Any string may use \${VAR} or \${VAR:-default}.
`;
    assert.doesNotThrow(() => parseConfig(source, {}));
  });

  it("expands references inside values, including list entries", () => {
    const source = `
project:
  name: \${PROJECT_NAME}
github:
  organization: vale-cli
  repositories:
    - \${MAIN_REPO}
    - vale-ls
discord:
  guild_id: "\${GUILD}"
`;
    const config = parseConfig(source, {
      PROJECT_NAME: "Vale",
      MAIN_REPO: "vale",
      GUILD: "42",
    });

    assert.equal(config.project.name, "Vale");
    assert.deepEqual(config.github.repositories, ["vale", "vale-ls"]);
    assert.equal(config.discord.guildId, "42");
  });

  it("still fails when a value references something unset", () => {
    const source = MINIMAL.replace("vale-cli", "${MISSING_ORG}");
    assert.throws(() => parseConfig(source, {}), /MISSING_ORG/);
  });
});

describe("the blog block", () => {
  it("is off unless configured, and defaults to the project feed channel", () => {
    assert.equal(parseConfig(MINIMAL, {}).blog, undefined);

    const config = parseConfig(`${MINIMAL}\nblog:\n  feed_url: https://vale.sh/blog/rss.xml\n`, {});
    assert.deepEqual(config.blog, { feedUrl: "https://vale.sh/blog/rss.xml", channel: null, skipCategories: [] });
    assert.equal(config.schedule.blogMs, 60 * 60 * 1000);
  });

  it("carries a dedicated channel when one is named", () => {
    const config = parseConfig(`${MINIMAL}\nblog:\n  feed_url: https://vale.sh/blog/rss.xml\n  channel: blog\n`, {});
    assert.equal(config.blog?.channel, "blog");
  });

  it("carries the categories to skip", () => {
    const config = parseConfig(`${MINIMAL}\nblog:\n  feed_url: https://vale.sh/blog/rss.xml\n  skip_categories: [Releases]\n`, {});
    assert.deepEqual(config.blog?.skipCategories, ["Releases"]);
  });

  it("rejects a feed URL that is not a URL", () => {
    assert.throws(() => parseConfig(`${MINIMAL}\nblog:\n  feed_url: rss.xml\n`, {}), ConfigError);
  });
});

describe("parseConfig", () => {
  it("accepts a minimal config and applies schedule defaults", () => {
    const config = parseConfig(MINIMAL, {});
    assert.equal(config.project.name, "Vale");
    assert.deepEqual(config.github.repositories, ["vale", "vale-ls"]);
    assert.equal(config.schedule.reconcileMs, 3_600_000);
    assert.equal(config.schedule.releasesMs, 900_000);
    assert.equal(config.privacy.publicSponsorAmounts, false);
  });

  it("rejects a repository given as owner/name", () => {
    const source = MINIMAL.replace("    - vale\n", "    - vale-cli/vale\n");
    assert.throws(() => parseConfig(source, {}), ConfigError);
  });

  it("rejects a non-numeric guild ID", () => {
    const source = MINIMAL.replace('"123456789"', "my-server");
    assert.throws(() => parseConfig(source, {}), ConfigError);
  });

  it("requires at least one repository", () => {
    const source = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories: []
discord:
  guild_id: "1"
`;
    assert.throws(() => parseConfig(source, {}), ConfigError);
  });

  it("defaults contribution roles to permanent and sponsor roles to revocable", () => {
    const config = parseConfig(
      `${MINIMAL}
opencollective:
  slug: vale
roles:
  contributor:
    name: Contributor
    github:
      merged_pr: true
  sponsor:
    name: Sponsor
    github_sponsors: true
    open_collective: true
`,
      {},
    );

    const contributor = config.roles.find((role) => role.key === "contributor");
    const sponsor = config.roles.find((role) => role.key === "sponsor");

    assert.equal(contributor?.permanent, true);
    assert.deepEqual(contributor?.criterion, {
      kind: "contribution",
      minimumMergedPrs: 1,
      repositories: null,
    });
    assert.equal(sponsor?.permanent, false);
    assert.deepEqual(sponsor?.criterion, {
      kind: "sponsor",
      providers: ["github_sponsors", "open_collective"],
      minimumMonthlyCents: 0,
    });
  });

  it("converts a sponsor tier threshold to cents", () => {
    const config = parseConfig(
      `${MINIMAL}
roles:
  gold_sponsor:
    name: Gold Sponsor
    github_sponsors: true
    minimum_monthly: 100
`,
      {},
    );

    const gold = config.roles.find((role) => role.key === "gold_sponsor");
    assert.deepEqual(gold?.criterion, {
      kind: "sponsor",
      providers: ["github_sponsors"],
      minimumMonthlyCents: 10_000,
    });
  });

  it("treats a manual role as maintainer-assigned", () => {
    const config = parseConfig(
      `${MINIMAL}
roles:
  maintainer:
    name: Maintainer
    manual: true
`,
      {},
    );
    assert.deepEqual(config.roles[0]?.criterion, { kind: "manual" });
  });

  it("parses role colour into an integer and carries hoist through", () => {
    const config = parseConfig(
      `${MINIMAL}
roles:
  contributor:
    name: Contributor
    color: "#57F287"
    hoist: true
    github:
      merged_pr: true
`,
      {},
    );

    assert.equal(config.roles[0]?.color, 0x57f287);
    assert.equal(config.roles[0]?.hoist, true);
  });

  it("accepts a colour without the leading hash", () => {
    const config = parseConfig(
      `${MINIMAL}\nroles:\n  c:\n    name: C\n    color: "57F287"\n    manual: true\n`,
      {},
    );
    assert.equal(config.roles[0]?.color, 0x57f287);
  });

  it("leaves colour and hoist null when unset, so nothing is restyled", () => {
    // Unset means "leave whatever the guild has", not "make it default".
    const config = parseConfig(
      `${MINIMAL}\nroles:\n  c:\n    name: C\n    manual: true\n`,
      {},
    );

    assert.equal(config.roles[0]?.color, null);
    assert.equal(config.roles[0]?.hoist, null);
  });

  it("rejects a colour that is not a six-digit hex value", () => {
    for (const bad of ["red", "#FFF", "#GGGGGG", "57F2870"]) {
      assert.throws(
        () =>
          parseConfig(
            `${MINIMAL}\nroles:\n  c:\n    name: C\n    color: "${bad}"\n    manual: true\n`,
            {},
          ),
        /hex colour/,
        bad,
      );
    }
  });

  it("rejects a role with no criteria", () => {
    assert.throws(
      () => parseConfig(`${MINIMAL}\nroles:\n  mystery:\n    name: Mystery\n`, {}),
      /has no criteria/,
    );
  });

  it("rejects a role combining more than one kind of criterion", () => {
    // Each role answers one question, so a person can hold each independently.
    const combinations = [
      "    github_sponsors: true\n    github:\n      merged_pr: true",
      "    github_sponsors: true\n    packages: true",
      "    packages: true\n    github:\n      merged_pr: true",
    ];

    for (const criteria of combinations) {
      assert.throws(
        () => parseConfig(`${MINIMAL}\nroles:\n  hybrid:\n    name: Hybrid\n${criteria}\n`, {}),
        /combines more than one kind of criterion/,
        `expected these to be rejected together:\n${criteria}`,
      );
    }
  });

  it("scopes a contribution role to the repositories it names", () => {
    const config = parseConfig(
      `${MINIMAL}
roles:
  lsp:
    name: Language Server
    github:
      merged_pr: true
      repositories:
        - vale-ls
`,
      {},
    );

    assert.deepEqual(config.roles[0]?.criterion, {
      kind: "contribution",
      minimumMergedPrs: 1,
      repositories: ["vale-ls"],
    });
  });

  it("accepts a third-party repository as a knowledge scope", () => {
    const config = parseConfig(WITH_EXTERNAL, {});

    assert.deepEqual(config.github.externalRepositories, ["redhat-documentation/vale-at-red-hat"]);
    assert.deepEqual(config.roles[0]?.criterion, {
      kind: "contribution",
      minimumMergedPrs: 1,
      repositories: ["redhat-documentation/vale-at-red-hat"],
    });
  });

  it("rejects a scope naming a repository it does not track", () => {
    assert.throws(
      () =>
        parseConfig(
          `${MINIMAL}
roles:
  lsp:
    name: Language Server
    github:
      merged_pr: true
      repositories:
        - not-tracked
`,
          {},
        ),
      /is not listed in github.repositories/,
    );
  });

  it("rejects an empty repository scope rather than matching nothing", () => {
    assert.throws(
      () =>
        parseConfig(
          `${MINIMAL}
roles:
  lsp:
    name: Language Server
    github:
      merged_pr: true
      repositories: []
`,
          {},
        ),
      /lists no repositories/,
    );
  });

  it("rejects an unqualified external repository", () => {
    assert.throws(
      () => parseConfig(WITH_EXTERNAL.replace("redhat-documentation/vale-at-red-hat", "just-a-name"), {}),
      /owner\/name/,
    );
  });

  it("requires a registry when a role is earned by publishing packages", () => {
    assert.throws(
      () =>
        parseConfig(
          `${MINIMAL}
roles:
  package_author:
    name: Package Author
    packages: true
`,
          {},
        ),
      /no "packages.repository" is configured/,
    );
  });

  it("defaults a package role to permanent", () => {
    const config = parseConfig(
      `${MINIMAL}
packages:
  repository: packages
roles:
  package_author:
    name: Package Author
    packages: true
`,
      {},
    );

    const role = config.roles.find((candidate) => candidate.key === "package_author");
    assert.equal(role?.permanent, true);
    assert.deepEqual(role?.criterion, { kind: "package", minimumPackages: 1 });
  });

  it("defaults excluded package owners to the project's own organization", () => {
    const config = parseConfig(`${MINIMAL}\npackages:\n  repository: packages\n`, {});

    assert.deepEqual(config.packages?.excludeOwners, ["vale-cli"]);
    assert.equal(config.packages?.path, "library.json");
  });

  it("rejects two roles mapping to the same Discord role name", () => {
    assert.throws(
      () =>
        parseConfig(
          `${MINIMAL}
roles:
  sponsor:
    name: Sponsor
    github_sponsors: true
  legacy_sponsor:
    name: sponsor
    open_collective: true
`,
          {},
        ),
      /role names must be unique/,
    );
  });

  it("requires an Open Collective slug when a role depends on it", () => {
    assert.throws(
      () =>
        parseConfig(
          `${MINIMAL}
roles:
  sponsor:
    name: Sponsor
    open_collective: true
`,
          {},
        ),
      /no "opencollective.slug" is configured/,
    );
  });
});

describe("sponsors", () => {
  it("has no spotlight and no page until the project configures one", () => {
    const config = parseConfig(MINIMAL);
    assert.equal(config.sponsors.pageUrl, null);
    assert.equal(config.sponsors.spotlight, null);
  });

  it("reads a threshold in whole currency units, and notes case-insensitively", () => {
    const config = parseConfig(`${MINIMAL}
sponsors:
  page_url: https://vale.sh/sponsor
  spotlight:
    minimum_monthly: 1000
    notes:
      Mintlify: Ships Vale as a built-in CI check
`);

    assert.equal(config.sponsors.pageUrl, "https://vale.sh/sponsor");
    assert.equal(config.sponsors.spotlight?.minimumMonthlyCents, 100_000);
    assert.deepEqual(config.sponsors.spotlight?.notes.get("mintlify"), {
      note: "Ships Vale as a built-in CI check",
      name: null,
      url: null,
    });
    // A spotlight of unbounded length would overflow the embed field.
    assert.equal(config.sponsors.spotlight?.limit, 4);
  });

  it("allows notes alone, so a threshold is not forced on a project", () => {
    const config = parseConfig(`${MINIMAL}
sponsors:
  spotlight:
    notes:
      algolia: Powers documentation search
`);

    assert.equal(config.sponsors.spotlight?.minimumMonthlyCents, null);
  });

  it("rejects a sponsorship page that is not a URL", () => {
    assert.throws(() => parseConfig(`${MINIMAL}\nsponsors:\n  page_url: vale.sh/sponsor\n`), ConfigError);
  });
});

describe("the shipped minimal config", () => {
  // The starting point the guide hands people. It has to parse with no
  // environment set at all, or the very first step of setup fails.
  const source = readFileSync(new URL("../../config/mergecord.minimal.yml", import.meta.url), "utf8");

  it("parses with nothing configured", () => {
    const config = parseConfig(source, {});

    assert.equal(config.github.repositories.length >= 1, true);
    assert.match(config.discord.guildId, /^\d+$/);
  });

  it("enables no optional feature, so a first run cannot half-work", () => {
    const config = parseConfig(source, {});

    assert.deepEqual(config.roles, []);
    assert.equal(config.gitbook, undefined);
    assert.equal(config.packages, undefined);
    assert.equal(config.showcase, undefined);
    assert.equal(config.faq, undefined);
    assert.equal(config.events, undefined);
    assert.equal(config.openCollective, undefined);
    assert.equal(config.sponsors.spotlight, null);
  });
});

describe("the shipped example config", () => {
  // Guards against the documented config drifting away from the schema.
  const source = readFileSync(new URL("../../config/mergecord.example.yml", import.meta.url), "utf8");

  /** Every variable the example expects, matching .env.example. */
  const ENV = { DISCORD_GUILD_ID: "123456789", GITBOOK_SPACE_ID: "space-abc" };

  it("parses with the environment it documents", () => {
    const config = parseConfig(source, ENV);

    assert.equal(config.project.name, "Vale");
    assert.equal(config.discord.guildId, "123456789");
    assert.deepEqual(config.github.repositories, ["vale", "vale-ls", "vale-action"]);
  });

  it("defines every role kind the bot supports", () => {
    const config = parseConfig(source, ENV);
    const kinds = new Set(config.roles.map((role) => role.criterion.kind));

    assert.deepEqual([...kinds].sort(), ["contribution", "manual", "package", "sponsor"]);
  });

  it("makes Contributor permanent and Sponsor revocable", () => {
    const config = parseConfig(source, ENV);

    assert.equal(config.roles.find((role) => role.key === "contributor")?.permanent, true);
    assert.equal(config.roles.find((role) => role.key === "sponsor")?.permanent, false);
  });

  it("sets a public docs site, so search results are openable", () => {
    // Without this the /docs command links into the GitBook application.
    const config = parseConfig(source, ENV);

    // The docs host, not the project's main domain: Vale's documentation is
    // Git-synced to docs.vale.sh while vale.sh serves the marketing site.
    assert.equal(config.gitbook?.spaceId, "space-abc");
    assert.equal(config.gitbook?.siteUrl, "https://docs.vale.sh");
  });

  it("names every variable it requires when the environment is empty", () => {
    for (const variable of Object.keys(ENV)) {
      const partial = { ...ENV };
      delete (partial as Record<string, string>)[variable];

      assert.throws(
        () => parseConfig(source, partial),
        new RegExp(variable),
        `expected a missing ${variable} to be reported by name`,
      );
    }
  });
});

describe("loadConfig", () => {
  const minimal = `
project:
  name: Vale
github:
  organization: vale-cli
  repositories:
    - vale
discord:
  guild_id: "1"
`;
  const fakeFetch = (status: number, body = minimal): typeof fetch =>
    (async (url: string | URL | Request) => {
      assert.equal(String(url), "https://example.org/mergecord.yml");
      return new Response(body, { status, statusText: status === 200 ? "OK" : "Not Found" });
    }) as typeof fetch;

  it("reads a URL once at startup", async () => {
    const config = await loadConfig("https://example.org/mergecord.yml", {}, fakeFetch(200));
    assert.equal(config.project.name, "Vale");
  });

  it("names the URL when the fetch is refused", async () => {
    await assert.rejects(loadConfig("https://example.org/mergecord.yml", {}, fakeFetch(404)), /404 Not Found/);
  });

  it("names the URL when the fetch fails outright", async () => {
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    await assert.rejects(loadConfig("https://example.org/mergecord.yml", {}, failing), /ECONNREFUSED/);
  });

  it("still reads a file path, and never fetches for one", async () => {
    const neverFetch = (async () => {
      throw new Error("fetched a file path");
    }) as typeof fetch;
    await assert.rejects(loadConfig("./does-not-exist.yml", {}, neverFetch), /Could not read config file/);
  });
});
