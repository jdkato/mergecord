import type { Guild, GuildMember, Role } from "discord.js";

import type { RoleConfig } from "../config/schema.js";
import { qualifiesForContributionRole } from "../contributors/service.js";
import { qualifiesForSponsorRole, type SupporterStatus } from "../sponsors/service.js";
import type { Store } from "../store/types.js";
import { logger } from "../util/logger.js";

/**
 * Role decisions.
 *
 * Roles represent different kinds of involvement rather than levels in a
 * hierarchy, so every role is evaluated independently and a person may hold
 * any combination of them.
 */

export interface RoleDecisionInput {
  roles: RoleConfig[];
  /**
   * Merged pull requests per repository. Project repositories are bare names;
   * third-party ones are `owner/name`.
   */
  contributions: ReadonlyMap<string, number>;
  /**
   * Which repositories make up the project itself. An unscoped contribution
   * role counts only these, so work on a third-party integration is knowledge
   * without being mistaken for contributing to the project.
   */
  projectRepositories: readonly string[];
  /** Packages published to the project's registry under this person's account. */
  packageCount: number;
  supporter: SupporterStatus | undefined;
  /** Role keys a maintainer granted explicitly. */
  manualRoleKeys: ReadonlySet<string>;
  /** Role keys the member already holds in Discord. */
  currentRoleKeys: ReadonlySet<string>;
}

export interface RoleDecision {
  add: RoleConfig[];
  remove: RoleConfig[];
}

/**
 * Decides which roles a member should gain or lose.
 *
 * Two rules keep this from taking recognition away unfairly:
 *
 *  - A permanent role is never removed once held. Contribution history does
 *    not stop being true.
 *  - A manual role is never touched at all, in either direction. It exists
 *    precisely for contributions GitHub cannot measure, so automation has no
 *    basis on which to judge it.
 */
export function decideRoles(input: RoleDecisionInput): RoleDecision {
  const decision: RoleDecision = { add: [], remove: [] };

  for (const role of input.roles) {
    const held = input.currentRoleKeys.has(role.key);
    const grantedManually = input.manualRoleKeys.has(role.key);

    if (role.criterion.kind === "manual") {
      // Maintainer-assigned only: grant what a maintainer recorded, and
      // otherwise leave the role entirely alone.
      if (grantedManually && !held) decision.add.push(role);
      continue;
    }

    const earned = grantedManually || satisfiesCriterion(role, input);

    if (earned && !held) {
      decision.add.push(role);
    } else if (!earned && held && !role.permanent) {
      decision.remove.push(role);
    }
  }

  return decision;
}

function satisfiesCriterion(role: RoleConfig, input: RoleDecisionInput): boolean {
  switch (role.criterion.kind) {
    case "contribution": {
      // An unscoped role counts the project; a scoped one counts exactly the
      // repositories it names, which is what makes it a knowledge marker.
      const scope = role.criterion.repositories ?? input.projectRepositories;
      return qualifiesForContributionRole(
        countIn(input.contributions, scope),
        role.criterion.minimumMergedPrs,
      );
    }
    case "sponsor":
      return qualifiesForSponsorRole(input.supporter, role.criterion);
    case "package":
      return input.packageCount >= role.criterion.minimumPackages;
    case "manual":
      return false;
  }
}

/** Merged pull requests across a set of repositories. */
export function countIn(
  contributions: ReadonlyMap<string, number>,
  repositories: readonly string[],
): number {
  let total = 0;
  for (const repository of repositories) total += contributions.get(repository) ?? 0;
  return total;
}

/* -------------------------------------------------------------------------- */
/* Applying decisions to a guild                                              */
/* -------------------------------------------------------------------------- */

const log = logger.child({ component: "roles" });

/** Maps configured roles onto the guild's actual roles, by name. */
export class RoleResolver {
  private readonly byKey = new Map<string, Role>();
  private readonly unresolved: string[] = [];
  private readonly unmanageable: string[] = [];

  constructor(guild: Guild, roles: RoleConfig[]) {
    const botHighest = guild.members.me?.roles.highest;

    for (const role of roles) {
      const match = guild.roles.cache.find(
        (candidate) => candidate.name.toLowerCase() === role.name.toLowerCase(),
      );

      if (!match) {
        this.unresolved.push(role.name);
        continue;
      }

      // Discord refuses role changes above the bot's own highest role, so
      // surfacing this at startup beats a run of confusing 403s later.
      if (botHighest && match.comparePositionTo(botHighest) >= 0) {
        this.unmanageable.push(role.name);
        continue;
      }

      this.byKey.set(role.key, match);
    }
  }

  get(roleKey: string): Role | undefined {
    return this.byKey.get(roleKey);
  }

  /** Role keys the member currently holds, restricted to configured roles. */
  currentRoleKeys(member: GuildMember): Set<string> {
    const keys = new Set<string>();
    for (const [key, role] of this.byKey) {
      if (member.roles.cache.has(role.id)) keys.add(key);
    }
    return keys;
  }

  /** Warnings worth surfacing once at startup rather than per-member. */
  problems(): { unresolved: string[]; unmanageable: string[] } {
    return { unresolved: [...this.unresolved], unmanageable: [...this.unmanageable] };
  }
}

export interface AppliedRoles {
  added: string[];
  removed: string[];
}

/**
 * Applies a decision to a member and records what the bot granted, so that a
 * later reconciliation can tell its own grants from a maintainer's.
 */
export async function applyRoles(
  store: Store,
  resolver: RoleResolver,
  member: GuildMember,
  decision: RoleDecision,
  reason: string,
): Promise<AppliedRoles> {
  const applied: AppliedRoles = { added: [], removed: [] };

  for (const role of decision.add) {
    const discordRole = resolver.get(role.key);
    if (!discordRole) continue;

    try {
      await member.roles.add(discordRole, reason);
      await store.recordGrantedRole(member.id, role.key);
      applied.added.push(role.name);
    } catch (error) {
      log.warn("Could not add role", {
        member: member.id,
        role: role.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const role of decision.remove) {
    const discordRole = resolver.get(role.key);
    if (!discordRole) continue;

    try {
      await member.roles.remove(discordRole, reason);
      await store.removeGrantedRole(member.id, role.key);
      applied.removed.push(role.name);
    } catch (error) {
      log.warn("Could not remove role", {
        member: member.id,
        role: role.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return applied;
}
