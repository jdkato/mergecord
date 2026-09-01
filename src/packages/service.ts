import { resolveChannel, type BotContext } from "../discord/context.js";
import { newPackageView, v2Payload } from "../discord/embeds.js";
import { logger } from "../util/logger.js";
import { countByOwner, fetchRegistry, type RegistryEntry } from "./registry.js";

/**
 * Package registry synchronisation.
 *
 * Publishing a package is a real contribution that leaves no trace in the
 * project's own repositories, so it is invisible to merged pull request
 * counts. Reading the registry is what makes it visible.
 */

const log = logger.child({ component: "packages" });

/** Set once the registry has been read, so later syncs announce rather than seed. */
const SEEDED_KEY = "packages:seeded";

export interface PackageSyncResult {
  total: number;
  announced: number;
  owners: number;
}

/**
 * Reads the registry, records what it contains, and announces anything newly
 * listed.
 *
 * The first run on a fresh database seeds silently, exactly as releases do: a
 * project adopting the bot should not have its whole package list announced.
 */
export async function syncPackages(ctx: BotContext): Promise<PackageSyncResult> {
  const settings = ctx.config.packages;
  if (!settings) return { total: 0, announced: 0, owners: 0 };

  const entries = await fetchRegistry(ctx.github, {
    repository: settings.repository,
    path: settings.path,
  });

  // A single state flag decides seeding, rather than inferring it from row
  // counts: an empty registry read must not re-arm seeding on the next sync.
  const seeding = (await ctx.store.getState(SEEDED_KEY)) === null;
  const result: PackageSyncResult = { total: entries.length, announced: 0, owners: 0 };

  for (const entry of entries) {
    const isNew = await ctx.store.markPackageSeen({
      name: entry.name,
      owner: entry.owner,
      repository: entry.repository,
      // Recorded as seeded so a recap never reports the first read of the
      // registry as a month's worth of new packages.
      seeded: seeding,
    });

    if (!isNew || seeding) continue;

    try {
      if (await announcePackage(ctx, entry)) result.announced += 1;
    } catch (error) {
      log.error("Could not announce a new package", {
        package: entry.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  result.owners = countByOwner(entries, settings.excludeOwners).size;

  if (seeding) {
    await ctx.store.setState(SEEDED_KEY, new Date().toISOString());
    log.info("Seeded the existing package registry without announcing it", { count: entries.length });
  }

  return result;
}

async function announcePackage(ctx: BotContext, entry: RegistryEntry): Promise<boolean> {
  const channel =
    (await resolveChannel(ctx, ctx.config.discord.channels.projectFeed)) ??
    (await resolveChannel(ctx, ctx.config.discord.channels.releases));

  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    log.warn("No feed channel available; skipping package announcement", { package: entry.name });
    return false;
  }

  await channel.send(v2Payload(newPackageView(ctx.config, entry)));
  log.info("Announced a newly registered package", { package: entry.name, owner: entry.owner });

  return true;
}

/**
 * How many registry packages a GitHub account publishes, respecting the
 * excluded owners.
 */
export async function packageCountFor(ctx: BotContext, githubLogin: string): Promise<number> {
  const settings = ctx.config.packages;
  if (!settings) return 0;

  const excluded = new Set(settings.excludeOwners.map((owner) => owner.toLowerCase()));
  if (excluded.has(githubLogin.toLowerCase())) return 0;

  return ctx.store.countPackagesByOwner(githubLogin);
}
