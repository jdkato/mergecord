import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RoleConfig } from "../config/schema.js";
import type { SupporterStatus } from "../sponsors/service.js";
import { decideRoles, type RoleDecisionInput } from "./roles.js";

const CONTRIBUTOR: RoleConfig = {
  key: "contributor",
  name: "Contributor",
  permanent: true,
  criterion: { kind: "contribution", minimumMergedPrs: 1, repositories: null },
};

const LSP_KNOWLEDGE: RoleConfig = {
  key: "lsp",
  name: "Language Server",
  permanent: true,
  criterion: { kind: "contribution", minimumMergedPrs: 1, repositories: ["vale-ls"] },
};

const ECOSYSTEM: RoleConfig = {
  key: "ecosystem",
  name: "Ecosystem",
  permanent: true,
  criterion: {
    kind: "contribution",
    minimumMergedPrs: 1,
    repositories: ["redhat-documentation/vale-at-red-hat"],
  },
};

const SPONSOR: RoleConfig = {
  key: "sponsor",
  name: "Sponsor",
  permanent: false,
  criterion: { kind: "sponsor", providers: ["github_sponsors", "open_collective"], minimumMonthlyCents: 0 },
};

const GOLD: RoleConfig = {
  key: "gold_sponsor",
  name: "Gold Sponsor",
  permanent: false,
  criterion: { kind: "sponsor", providers: ["github_sponsors"], minimumMonthlyCents: 10_000 },
};

const PACKAGE_AUTHOR: RoleConfig = {
  key: "package_author",
  name: "Package Author",
  permanent: true,
  criterion: { kind: "package", minimumPackages: 1 },
};

const MAINTAINER: RoleConfig = {
  key: "maintainer",
  name: "Maintainer",
  permanent: true,
  criterion: { kind: "manual" },
};

const supporter = (cents: number): SupporterStatus => ({
  githubLogin: "alice",
  monthlyAmountCents: cents,
  providers: ["github_sponsors"],
});

const input = (over: Partial<RoleDecisionInput> = {}): RoleDecisionInput => ({
  roles: [CONTRIBUTOR, SPONSOR, GOLD, MAINTAINER],
  contributions: new Map(),
  projectRepositories: ["vale", "vale-ls", "vale-action"],
  packageCount: 0,
  supporter: undefined,
  manualRoleKeys: new Set(),
  currentRoleKeys: new Set(),
  ...over,
});

const names = (roles: RoleConfig[]) => roles.map((role) => role.name).sort();

describe("decideRoles", () => {
  it("grants nothing to someone with no contributions or sponsorship", () => {
    const decision = decideRoles(input());
    assert.deepEqual(decision.add, []);
    assert.deepEqual(decision.remove, []);
  });

  it("grants Contributor on a first merged pull request", () => {
    const decision = decideRoles(input({ contributions: new Map([["vale", 1]]) }));
    assert.deepEqual(names(decision.add), ["Contributor"]);
  });

  it("lets someone hold Contributor and Sponsor at once", () => {
    const decision = decideRoles(input({ contributions: new Map([["vale", 5]]), supporter: supporter(500) }));
    assert.deepEqual(names(decision.add), ["Contributor", "Sponsor"]);
  });

  it("grants a tier role alongside the base sponsor role", () => {
    const decision = decideRoles(input({ supporter: supporter(10_000) }));
    assert.deepEqual(names(decision.add), ["Gold Sponsor", "Sponsor"]);
  });

  it("never removes a permanent role once held", () => {
    const decision = decideRoles(
      input({ contributions: new Map(), currentRoleKeys: new Set(["contributor"]) }),
    );
    assert.deepEqual(decision.remove, []);
  });

  it("removes a sponsor role when sponsorship lapses", () => {
    const decision = decideRoles(
      input({ supporter: undefined, currentRoleKeys: new Set(["sponsor", "gold_sponsor"]) }),
    );
    assert.deepEqual(names(decision.remove), ["Gold Sponsor", "Sponsor"]);
  });

  it("drops only the tier role when support falls below the threshold", () => {
    const decision = decideRoles(
      input({ supporter: supporter(500), currentRoleKeys: new Set(["sponsor", "gold_sponsor"]) }),
    );
    assert.deepEqual(names(decision.remove), ["Gold Sponsor"]);
    assert.deepEqual(decision.add, []);
  });

  it("leaves a manual role alone when no maintainer granted it", () => {
    const decision = decideRoles(input({ currentRoleKeys: new Set(["maintainer"]) }));
    assert.deepEqual(decision.add, []);
    assert.deepEqual(decision.remove, []);
  });

  it("grants a manual role a maintainer recorded", () => {
    const decision = decideRoles(input({ manualRoleKeys: new Set(["maintainer"]) }));
    assert.deepEqual(names(decision.add), ["Maintainer"]);
  });

  it("honours a manual grant of an automatic role", () => {
    // Recognition for documentation, triage, or design, which merged pull
    // request counts cannot see.
    const decision = decideRoles(
      input({ contributions: new Map(), manualRoleKeys: new Set(["contributor"]) }),
    );
    assert.deepEqual(names(decision.add), ["Contributor"]);
  });

  it("keeps a manually granted sponsor role while the grant stands", () => {
    const decision = decideRoles(
      input({ manualRoleKeys: new Set(["sponsor"]), currentRoleKeys: new Set(["sponsor"]) }),
    );
    assert.deepEqual(decision.remove, []);
  });

  it("makes no changes when the current state already matches", () => {
    const decision = decideRoles(
      input({
        contributions: new Map([["vale", 5]]),
        supporter: supporter(500),
        currentRoleKeys: new Set(["contributor", "sponsor"]),
      }),
    );
    assert.deepEqual(decision.add, []);
    assert.deepEqual(decision.remove, []);
  });

  it("grants Package Author to someone publishing a registry package", () => {
    const decision = decideRoles(input({ roles: [PACKAGE_AUTHOR], packageCount: 1 }));
    assert.deepEqual(names(decision.add), ["Package Author"]);
  });

  it("does not grant Package Author to someone publishing none", () => {
    assert.deepEqual(decideRoles(input({ roles: [PACKAGE_AUTHOR], packageCount: 0 })).add, []);
  });

  it("respects a raised package threshold", () => {
    const strict: RoleConfig = {
      ...PACKAGE_AUTHOR,
      criterion: { kind: "package", minimumPackages: 3 },
    };

    assert.deepEqual(decideRoles(input({ roles: [strict], packageCount: 2 })).add, []);
    assert.deepEqual(names(decideRoles(input({ roles: [strict], packageCount: 3 })).add), [
      "Package Author",
    ]);
  });

  it("keeps Package Author after a package is delisted", () => {
    // Permanent by default: having published one does not stop being true.
    const decision = decideRoles(
      input({
        roles: [PACKAGE_AUTHOR],
        packageCount: 0,
        currentRoleKeys: new Set(["package_author"]),
      }),
    );
    assert.deepEqual(decision.remove, []);
  });

  it("lets someone hold Package Author alongside Contributor and Sponsor", () => {
    const decision = decideRoles(
      input({
        roles: [CONTRIBUTOR, SPONSOR, PACKAGE_AUTHOR],
        contributions: new Map([["vale", 3]]),
        packageCount: 1,
        supporter: supporter(500),
      }),
    );
    assert.deepEqual(names(decision.add), ["Contributor", "Package Author", "Sponsor"]);
  });

  it("grants a scoped role only for work in the named repository", () => {
    // Knowledge of an area, not recognition for contributing generally.
    assert.deepEqual(
      names(decideRoles(input({ roles: [LSP_KNOWLEDGE], contributions: new Map([["vale-ls", 1]]) })).add),
      ["Language Server"],
    );
    assert.deepEqual(
      decideRoles(input({ roles: [LSP_KNOWLEDGE], contributions: new Map([["vale", 20]]) })).add,
      [],
    );
  });

  it("sums only the repositories a scoped role names", () => {
    const strict: RoleConfig = {
      ...LSP_KNOWLEDGE,
      criterion: { kind: "contribution", minimumMergedPrs: 3, repositories: ["vale-ls"] },
    };
    const contributions = new Map([
      ["vale", 50],
      ["vale-ls", 2],
    ]);

    assert.deepEqual(decideRoles(input({ roles: [strict], contributions })).add, []);
  });

  it("counts third-party repositories for a scoped role", () => {
    const contributions = new Map([["redhat-documentation/vale-at-red-hat", 4]]);
    assert.deepEqual(names(decideRoles(input({ roles: [ECOSYSTEM], contributions })).add), ["Ecosystem"]);
  });

  it("keeps third-party work out of the unscoped Contributor role", () => {
    // Maintaining a third-party style is knowledge, not a contribution to the
    // project itself.
    const contributions = new Map([["redhat-documentation/vale-at-red-hat", 9]]);
    assert.deepEqual(decideRoles(input({ roles: [CONTRIBUTOR], contributions })).add, []);
  });

  it("lets someone hold Contributor and an area role at once", () => {
    const contributions = new Map([
      ["vale", 3],
      ["vale-ls", 2],
    ]);

    assert.deepEqual(names(decideRoles(input({ roles: [CONTRIBUTOR, LSP_KNOWLEDGE], contributions })).add), [
      "Contributor",
      "Language Server",
    ]);
  });

  it("respects a raised contribution threshold", () => {
    const strict: RoleConfig = {
      ...CONTRIBUTOR,
      criterion: { kind: "contribution", minimumMergedPrs: 5, repositories: null },
    };

    assert.deepEqual(decideRoles(input({ roles: [strict], contributions: new Map([["vale", 4]]) })).add, []);
    assert.deepEqual(names(decideRoles(input({ roles: [strict], contributions: new Map([["vale", 5]]) })).add), [
      "Contributor",
    ]);
  });

  it("removes a revocable contribution role when configured that way", () => {
    const revocable: RoleConfig = { ...CONTRIBUTOR, permanent: false };
    const decision = decideRoles(
      input({ roles: [revocable], contributions: new Map(), currentRoleKeys: new Set(["contributor"]) }),
    );
    assert.deepEqual(names(decision.remove), ["Contributor"]);
  });
});
