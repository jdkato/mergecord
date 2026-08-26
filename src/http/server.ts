import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { BotContext } from "../discord/context.js";
import { handleEvent } from "../github/handler.js";
import { parseEvent, verifySignature } from "../github/webhooks.js";
import { LinkingError } from "../identity/linking.js";
import { reconcileMember } from "../jobs/reconcile.js";
import { logger } from "../util/logger.js";

/**
 * The bot's only inbound HTTP surface: GitHub's webhook deliveries and the
 * OAuth callback that completes account linking.
 */

const log = logger.child({ component: "http" });

/** Refuse oversized bodies rather than buffering them. GitHub caps at 25 MB. */
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export interface ServerOptions {
  ctx: BotContext;
  webhookSecret: string | null;
}

export function createHttpServer(options: ServerOptions): Server {
  return createServer((req, res) => {
    handleRequest(req, res, options).catch((error) => {
      log.error("Unhandled error serving request", {
        url: req.url,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) send(res, 500, "text/plain", "Internal Server Error");
    });
  });
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, options: ServerOptions): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/healthz") {
    return send(res, 200, "text/plain", "ok");
  }

  if (req.method === "POST" && url.pathname === "/webhooks/github") {
    return handleWebhook(req, res, options);
  }

  if (req.method === "GET" && url.pathname === "/oauth/github/callback") {
    return handleOAuthCallback(url, res, options.ctx);
  }

  send(res, 404, "text/plain", "Not Found");
}

/* -------------------------------------------------------------------------- */
/* GitHub webhooks                                                            */
/* -------------------------------------------------------------------------- */

async function handleWebhook(req: IncomingMessage, res: ServerResponse, options: ServerOptions): Promise<void> {
  if (!options.webhookSecret) {
    // Accepting unverified deliveries would let anyone forge project events.
    log.warn("Rejected a webhook delivery because GITHUB_WEBHOOK_SECRET is not set");
    return send(res, 503, "text/plain", "Webhooks are not configured");
  }

  let body: Buffer;
  try {
    body = await readBody(req);
  } catch (error) {
    return send(res, 413, "text/plain", (error as Error).message);
  }

  const signature = header(req, "x-hub-signature-256");
  if (!verifySignature(options.webhookSecret, body, signature)) {
    log.warn("Rejected a webhook delivery with an invalid signature", {
      delivery: header(req, "x-github-delivery"),
    });
    return send(res, 401, "text/plain", "Invalid signature");
  }

  const eventName = header(req, "x-github-event") ?? "";

  let payload: unknown;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return send(res, 400, "text/plain", "Malformed JSON");
  }

  const event = parseEvent(eventName, payload);

  // Acknowledge before doing the work. GitHub times deliveries out at ten
  // seconds, and reconciliation covers anything that fails after this point.
  send(res, 202, "text/plain", event ? "Accepted" : "Ignored");

  if (!event) {
    log.debug("Ignored webhook event", { event: eventName });
    return;
  }

  try {
    await handleEvent(options.ctx, event);
  } catch (error) {
    log.error("Could not handle webhook event", {
      event: eventName,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/* -------------------------------------------------------------------------- */
/* OAuth callback                                                             */
/* -------------------------------------------------------------------------- */

async function handleOAuthCallback(url: URL, res: ServerResponse, ctx: BotContext): Promise<void> {
  if (!ctx.linking) return send(res, 503, "text/plain", "Account linking is not configured");

  const error = url.searchParams.get("error");
  if (error) {
    const description = url.searchParams.get("error_description") ?? error;
    return sendPage(res, 400, "Link cancelled", description);
  }

  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");

  if (!state || !code) {
    return sendPage(res, 400, "Link failed", "The callback was missing its state or code parameter.");
  }

  try {
    const result = await ctx.linking.completeLink(state, code);

    // Grant whatever the new link entitles them to straight away, so the
    // effect of linking is visible immediately rather than at the next sweep.
    let rolesNote = "";
    try {
      const applied = await reconcileMember(ctx, result.discordUserId);
      if (applied && applied.added.length > 0) {
        rolesNote = ` You were given: ${applied.added.join(", ")}.`;
      }
    } catch (cause) {
      log.warn("Linked successfully but could not assign roles", {
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }

    sendPage(
      res,
      200,
      "Account linked",
      `Your Discord account is now linked to @${result.githubLogin}.${rolesNote} ` +
        "You can close this tab and return to Discord.",
      followLinks(ctx.config),
    );
  } catch (cause) {
    const message =
      cause instanceof LinkingError ? cause.message : "Something went wrong completing the link.";
    if (!(cause instanceof LinkingError)) {
      log.error("OAuth callback failed", {
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
    sendPage(res, 400, "Link failed", message);
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;

    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, contentType: string, body: string): void {
  res.writeHead(status, { "content-type": contentType, "content-length": Buffer.byteLength(body) });
  res.end(body);
}

/**
 * The one moment a member is on a project web page and feeling good about it
 * is right after linking; a quiet follow invitation belongs there and only
 * there.
 */
function followLinks(config: BotContext["config"]): { label: string; href: string }[] {
  const links = [
    {
      label: `Follow @${config.github.sponsorsAccount} on GitHub`,
      href: `https://github.com/${config.github.sponsorsAccount}`,
    },
  ];
  if (config.project.twitter) {
    links.push({
      label: `Follow @${config.project.twitter} on X`,
      href: `https://x.com/${config.project.twitter}`,
    });
  }
  return links;
}

/** Both title and message are escaped here, so callers pass plain text. */
function sendPage(
  res: ServerResponse,
  status: number,
  title: string,
  message: string,
  links: { label: string; href: string }[] = [],
): void {
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    <style>
      body { font-family: system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1.5rem;
             line-height: 1.6; color: #1c1c1e; background: #fff; }
      h1 { font-size: 1.4rem; margin-bottom: 0.5rem; }
      p { color: #48484a; }
      ul { padding-left: 1.2rem; }
      a { color: #0a66c2; }
      @media (prefers-color-scheme: dark) {
        body { color: #f2f2f7; background: #1c1c1e; }
        p { color: #aeaeb2; }
        a { color: #6cb2ff; }
      }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
${renderLinks(links)}  </body>
</html>`;

  send(res, status, "text/html; charset=utf-8", html);
}

function renderLinks(links: { label: string; href: string }[]): string {
  if (links.length === 0) return "";
  const items = links
    .map((link) => `      <li><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`)
    .join("\n");
  return `    <p>While you're here:</p>\n    <ul>\n${items}\n    </ul>\n`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
