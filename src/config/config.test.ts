import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { interpolate, parseConfig } from "./load.js";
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
    assert.deepEqual(contributor?.criterion, { kind: "contribution", minimumMergedPrs: 1 });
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

  it("rejects a role with no criteria", () => {
    assert.throws(
      () => parseConfig(`${MINIMAL}\nroles:\n  mystery:\n    name: Mystery\n`, {}),
      /has no criteria/,
    );
  });

  it("rejects a role mixing sponsorship and contribution criteria", () => {
    assert.throws(
      () =>
        parseConfig(
          `${MINIMAL}
roles:
  hybrid:
    name: Hybrid
    github_sponsors: true
    github:
      merged_pr: true
`,
          {},
        ),
      /mixes sponsorship and contribution/,
    );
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

describe("the shipped example config", () => {
  // Guards against the documented config drifting away from the schema.
  const source = readFileSync(new URL("../../config/forgecord.example.yml", import.meta.url), "utf8");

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

    assert.deepEqual([...kinds].sort(), ["contribution", "manual", "sponsor"]);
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
