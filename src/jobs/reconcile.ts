import { getProfile, syncContributions } from "../contributors/service.js";
import { packageCountFor, syncPackages } from "../packages/service.js";
import { postMonthlyRecap } from "../feed/recap.js";
import { sweepStyleRepos } from "../styles/service.js";
import { loadSupporters, syncSponsors, type SupporterStatus } from "../sponsors/service.js";
import { applyRoles, decideRoles, RoleResolver, type AppliedRoles } from "../discord/roles.js";
import { fetchMember, getRoleResolver, type BotContext } from "../discord/context.js";
import { logger } from "../util/logger.js";

/**
 * Periodic reconciliation.
 *
 * Webhooks give immediate updates but can be missed, rejected, or delivered
 * out of order. Reconciliation recomputes the desired state from the providers
 * and corrects whatever drifted, which is what lets the event path stay simple.
 */

const log = logger.child({ component: "reconcile" });

const REASON = "Mergecord reconciliation";

/**
 * Reconciles one member's roles against current contribution and sponsorship
 * state. Returns null when the member is not in the guild.
 */
export async function reconcileMember(
  ctx: BotContext,
  discordUserId: string,
  options: { resolver?: RoleResolver; supporters?: Map<string, SupporterStatus> } = {},
): Promise<AppliedRoles | null> {
  const member = await fetchMember(ctx, discordUserId);
  if (!member) return null;

  const resolver = options.resolver ?? (await getRoleResolver(ctx));
  const supporters = options.supporters ?? (await loadSupporters(ctx.store));

  const link = await ctx.store.getLinkByDiscordId(discordUserId);
  const manualGrants = await ctx.store.listManualGrants(discordUserId);

  // Without a link there is no GitHub identity to evaluate, so only manual
  // grants apply. Automatic roles already held are left alone if permanent.
  const profile = link ? await getProfile(ctx.store, link.githubUserId) : null;
  const supporter = link ? supporters.get(link.githubLogin.toLowerCase()) : undefined;
  const packageCount = link ? await packageCountFor(ctx, link.githubLogin) : 0;

  // Both project and third-party repositories, since a scoped role may name
  // either; the project/external split is applied per role, not here.
  const contributions = new Map<string, number>(
    [...(profile?.repositories ?? []), ...(profile?.externalRepositories ?? [])].map((entry) => [
      entry.repository,
      entry.mergedPrCount,
    ]),
  );

  const decision = decideRoles({
    roles: ctx.config.roles,
    contributions,
    projectRepositories: ctx.config.github.repositories,
    packageCount,
    supporter,
    manualRoleKeys: new Set(manualGrants.map((grant) => grant.roleKey)),
    currentRoleKeys: resolver.currentRoleKeys(member),
  });

  if (decision.add.length === 0 && decision.remove.length === 0) {
    return { added: [], removed: [] };
  }

  return applyRoles(ctx.store, resolver, member, decision, REASON);
}

export interface ReconcileSummary {
  membersChecked: number;
  rolesAdded: number;
  rolesRemoved: number;
  contributors: number;
  sponsors: { githubSponsors: number; openCollective: number };
}

/**
 * Full reconciliation: refresh provider state, then bring every linked
 * member's roles in line with it.
 */
export async function reconcileAll(ctx: BotContext): Promise<ReconcileSummary> {
  log.info("Starting reconciliation");

  const sponsors = await syncSponsors(ctx.store, ctx.github, ctx.openCollective);
  const { contributors } = await syncContributions(ctx.store, ctx.github);

  if (ctx.config.packages) {
    try {
      await syncPackages(ctx);
    } catch (error) {
      // A registry that cannot be read must not stall role reconciliation.
      log.error("Could not sync the package registry", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  try {
    await postMonthlyRecap(ctx);
  } catch (error) {
    // The recap is a bonus; a failed post must not stall reconciliation.
    log.error("Could not post the monthly recap", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (ctx.config.styles) {
    try {
      await sweepStyleRepos(ctx);
    } catch (error) {
      // Discovery is a bonus; a failed sweep must not stall reconciliation.
      log.error("Could not sweep the style topic", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const resolver = await getRoleResolver(ctx);
  const problems = resolver.problems();

  if (problems.unresolved.length > 0) {
    log.warn("Configured roles do not exist in the guild", { roles: problems.unresolved });
  }
  if (problems.unmanageable.length > 0) {
    log.warn("Configured roles sit at or above the bot's own role and cannot be managed", {
      roles: problems.unmanageable,
    });
  }

  const supporters = await loadSupporters(ctx.store);
  const links = await ctx.store.listLinks();

  const summary: ReconcileSummary = {
    membersChecked: 0,
    rolesAdded: 0,
    rolesRemoved: 0,
    contributors,
    sponsors,
  };

  for (const link of links) {
    try {
      const applied = await reconcileMember(ctx, link.discordUserId, { resolver, supporters });
      if (!applied) continue;

      summary.membersChecked += 1;
      summary.rolesAdded += applied.added.length;
      summary.rolesRemoved += applied.removed.length;
    } catch (error) {
      // One member's failure must not abort the sweep.
      log.warn("Could not reconcile member", {
        discordUserId: link.discordUserId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await ctx.store.pruneExpiredOAuthStates();

  log.info("Reconciliation complete", { ...summary, sponsors: undefined });
  return summary;
}
