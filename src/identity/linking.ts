import { randomBytes } from "node:crypto";

import type { Store } from "../store/types.js";
import { logger } from "../util/logger.js";

/**
 * Links a Discord account to a GitHub account through GitHub's OAuth flow.
 *
 * Only `read:user` is requested — enough to learn who authorized, and nothing
 * more. The resulting access token is used once to identify the user and then
 * discarded; the bot stores the immutable GitHub user ID, never a token.
 */

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_URL = "https://api.github.com/user";

/** A link attempt is short-lived; a stale one should be restarted, not resumed. */
export const STATE_TTL_MS = 10 * 60 * 1000;

export class LinkingError extends Error {}

export interface LinkResult {
  discordUserId: string;
  githubUserId: number;
  githubLogin: string;
}

export class LinkingService {
  private readonly store: Store;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly log = logger.child({ component: "linking" });

  constructor(store: Store, options: { clientId: string; clientSecret: string; redirectUri: string }) {
    this.store = store;
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.redirectUri = options.redirectUri;
  }

  /**
   * Starts a link. The returned URL is single-use and must be delivered
   * privately, because anyone holding it could bind their own GitHub account
   * to the requesting Discord user.
   */
  async createAuthorizationUrl(discordUserId: string, now: Date = new Date()): Promise<string> {
    const state = randomBytes(32).toString("base64url");

    await this.store.createOAuthState({
      state,
      discordUserId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + STATE_TTL_MS),
    });

    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set("client_id", this.clientId);
    url.searchParams.set("redirect_uri", this.redirectUri);
    url.searchParams.set("scope", "read:user");
    url.searchParams.set("state", state);
    // Force the consent screen so a shared browser cannot silently link the
    // account already signed in.
    url.searchParams.set("prompt", "consent");

    return url.toString();
  }

  /** Completes a link from the OAuth callback. */
  async completeLink(state: string, code: string, now: Date = new Date()): Promise<LinkResult> {
    const pending = await this.store.consumeOAuthState(state, now);
    if (!pending) {
      throw new LinkingError("This link has already been used or has expired. Run `/link github` again.");
    }

    const accessToken = await this.exchangeCode(code);
    const githubUser = await this.fetchUser(accessToken);

    await this.store.linkIdentity({
      discordUserId: pending.discordUserId,
      githubUserId: githubUser.id,
      githubLogin: githubUser.login,
    });

    this.log.info("Linked accounts", {
      discordUserId: pending.discordUserId,
      githubUserId: githubUser.id,
    });

    return {
      discordUserId: pending.discordUserId,
      githubUserId: githubUser.id,
      githubLogin: githubUser.login,
    };
  }

  private async exchangeCode(code: string): Promise<string> {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        redirect_uri: this.redirectUri,
      }),
    });

    if (!response.ok) {
      throw new LinkingError(`GitHub rejected the token exchange (${response.status}).`);
    }

    const body = (await response.json()) as { access_token?: string; error_description?: string; error?: string };
    if (!body.access_token) {
      throw new LinkingError(body.error_description ?? body.error ?? "GitHub did not return an access token.");
    }

    return body.access_token;
  }

  private async fetchUser(accessToken: string): Promise<{ id: number; login: string }> {
    const response = await fetch(USER_URL, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${accessToken}`,
        "user-agent": "mergecord",
      },
    });

    if (!response.ok) {
      throw new LinkingError(`Could not read your GitHub profile (${response.status}).`);
    }

    const body = (await response.json()) as { id: number; login: string };
    return { id: body.id, login: body.login };
  }
}
