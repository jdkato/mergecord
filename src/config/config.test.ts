import assert from "node:assert/strict";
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
