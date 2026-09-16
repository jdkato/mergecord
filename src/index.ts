import { Events } from "discord.js";

import { loadSecrets } from "./config/env.js";
import { loadConfig } from "./config/load.js";
import { ConfigError } from "./config/schema.js";
import { createClient, registerFaqNudgeHandler, registerInteractionHandler, registerWelcomeHandler } from "./discord/client.js";
import { getRoleResolver, type BotContext } from "./discord/context.js";
import { GitHubClient } from "./github/client.js";
import { updateDashboard } from "./dashboard/service.js";
import { syncEvents } from "./events/service.js";
import { AlgoliaDocsClient } from "./algolia/client.js";
import { sweepBlog } from "./blog/service.js";
import { GitBookClient } from "./gitbook/client.js";
import { createHttpServer } from "./http/server.js";
import { LinkingService } from "./identity/linking.js";
import { reconcileAll } from "./jobs/reconcile.js";
import { startScheduler } from "./jobs/scheduler.js";
import { OpenCollectiveClient } from "./opencollective/client.js";
import { pollReleases } from "./releases/service.js";
import { sweepSupport } from "./support/service.js";
import { SqliteStore } from "./store/sqlite.js";
import { logger } from "./util/logger.js";

const log = logger.child({ component: "mergecord" });

async function main(): Promise<void> {
  const secrets = loadSecrets();
  const config = await loadConfig(secrets.configPath);

  log.info("Starting Mergecord", {
    project: config.project.name,
    organization: config.github.organization,
    repositories: config.github.repositories.length,
    roles: config.roles.length,
  });

  const store = SqliteStore.open(secrets.databasePath);
  const github = new GitHubClient(secrets.githubToken, config);

  const openCollective = config.openCollective
    ? new OpenCollectiveClient(config.openCollective.slug, process.env.OPENCOLLECTIVE_API_KEY ?? null)
    : null;

  const client = createClient(config);

  const linking =
    secrets.githubOAuth && secrets.publicUrl
      ? new LinkingService(store, {
          clientId: secrets.githubOAuth.clientId,
          clientSecret: secrets.githubOAuth.clientSecret,
          redirectUri: `${secrets.publicUrl}/oauth/github/callback`,
        })
      : null;

  if (!linking) {
    log.warn(
      "Account linking is disabled. Set GITHUB_OAUTH_CLIENT_ID, GITHUB_OAUTH_CLIENT_SECRET, and PUBLIC_URL to enable it.",
    );
  }

  // GitBook wins when both backends are configured: it searches the space
  // directly, while DocSearch sees only what its crawler has indexed.
  const docs =
    config.gitbook && secrets.gitbookToken
      ? new GitBookClient({ token: secrets.gitbookToken, spaceId: config.gitbook.spaceId })
      : config.algolia
        ? new AlgoliaDocsClient(config.algolia)
        : null;

  if (config.gitbook && !docs) {
    log.warn("A GitBook space is configured but GITBOOK_TOKEN is not set; /docs will be unavailable");
  }

  if (config.gitbook && !config.gitbook.siteUrl) {
    log.warn(
      "gitbook.site_url is not set. Search results will link into the GitBook application, " +
        "which community members without edit access cannot open.",
    );
  }

  const ctx: BotContext = { config, store, github, openCollective, linking, docs, client };

  registerInteractionHandler(ctx);
  registerWelcomeHandler(ctx);
  registerFaqNudgeHandler(ctx);

  client.once(Events.ClientReady, (ready) => {
    log.info("Connected to Discord", { user: ready.user.tag });
    void onReady(ctx);
  });

  const server = createHttpServer({ ctx, webhookSecret: secrets.githubWebhookSecret });
  // HOST narrows the bind (e.g. 127.0.0.1 behind a reverse proxy on the same
  // box). Unset keeps the container-friendly default of every interface.
  const onListening = () => {
    log.info("HTTP server listening", { port: secrets.httpPort, host: secrets.httpHost ?? "*" });
  };
  if (secrets.httpHost) {
    server.listen(secrets.httpPort, secrets.httpHost, onListening);
  } else {
    server.listen(secrets.httpPort, onListening);
  }

  if (!secrets.githubWebhookSecret) {
    log.warn(
      "GITHUB_WEBHOOK_SECRET is not set, so webhook deliveries will be refused. " +
        "The bot still works through periodic reconciliation, just less promptly.",
    );
  }

  await client.login(secrets.discordToken);

  const shutdown = async (signal: string) => {
    log.info("Shutting down", { signal });
    server.close();
    await client.destroy();
    await store.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

/**
 * Startup work that needs a live gateway connection: surface role
 * misconfiguration early, then start the periodic jobs.
 */
async function onReady(ctx: BotContext): Promise<void> {
  try {
    const resolver = await getRoleResolver(ctx);
    const problems = resolver.problems();

    if (problems.unresolved.length > 0) {
      log.warn("These configured roles do not exist in the guild and will be skipped", {
        roles: problems.unresolved,
      });
    }
    if (problems.unmanageable.length > 0) {
      log.warn(
        "These roles sit at or above the bot's own role, so Discord will not let it manage them. " +
          "Move the bot's role above them in Server Settings → Roles.",
        { roles: problems.unmanageable },
      );
    }
  } catch (error) {
    log.error("Could not inspect guild roles at startup", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  startScheduler([
    {
      name: "reconcile",
      intervalMs: ctx.config.schedule.reconcileMs,
      runOnStart: true,
      run: () => reconcileAll(ctx),
    },
    {
      name: "releases",
      intervalMs: ctx.config.schedule.releasesMs,
      runOnStart: true,
      run: () => pollReleases(ctx),
    },
    ...(ctx.config.support
      ? [
          {
            name: "support",
            intervalMs: ctx.config.schedule.supportMs,
            runOnStart: true,
            run: () => sweepSupport(ctx),
          },
        ]
      : []),
    {
      name: "dashboard",
      intervalMs: ctx.config.schedule.dashboardMs,
      runOnStart: true,
      run: () => updateDashboard(ctx),
    },
    ...(ctx.config.events
      ? [
          {
            name: "events",
            intervalMs: ctx.config.schedule.eventsMs,
            runOnStart: true,
            run: () => syncEvents(ctx),
          },
        ]
      : []),
    ...(ctx.config.blog
      ? [
          {
            name: "blog",
            intervalMs: ctx.config.schedule.blogMs,
            runOnStart: true,
            run: () => sweepBlog(ctx),
          },
        ]
      : []),
  ]);
}

main().catch((error) => {
  if (error instanceof ConfigError) {
    // Configuration problems are the user's to fix, so show the message rather
    // than a stack trace pointing into the loader.
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    return;
  }

  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
