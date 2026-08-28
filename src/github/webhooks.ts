import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * GitHub webhook verification and event narrowing.
 *
 * Webhooks give the bot immediate updates; the reconciliation job is what
 * makes a missed or rejected delivery recoverable.
 */

export class WebhookVerificationError extends Error {}

/**
 * Verifies GitHub's `X-Hub-Signature-256` header against the raw request body.
 *
 * The comparison is constant-time, and the body must be the exact bytes GitHub
 * sent — re-serializing parsed JSON will not produce a matching digest.
 */
export function verifySignature(secret: string, body: Buffer | string, signatureHeader: string | undefined): boolean {
  if (!signatureHeader) return false;

  const expected = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const provided = Buffer.from(signatureHeader);
  const expectedBuffer = Buffer.from(expected);

  // timingSafeEqual throws on a length mismatch, which itself leaks length; a
  // length check first keeps the comparison total and constant-time in the
  // case that matters.
  if (provided.length !== expectedBuffer.length) return false;
  return timingSafeEqual(provided, expectedBuffer);
}

export interface ReleaseEvent {
  kind: "release";
  action: string;
  repository: string;
  releaseId: number;
}

export interface PullRequestMergedEvent {
  kind: "pull_request_merged";
  repository: string;
  number: number;
  title: string;
  htmlUrl: string;
  mergedAt: Date;
  labels: string[];
  author: { id: number; login: string } | null;
}

export interface SponsorshipEvent {
  kind: "sponsorship";
  action: string;
  accountId: string;
  login: string | null;
  monthlyAmountCents: number;
  isOneTime: boolean;
  /** Private sponsorships still grant roles, but are never named publicly. */
  isPrivate: boolean;
}

export interface IssueClosedEvent {
  kind: "issue_closed";
  repository: string;
  number: number;
  title: string;
  htmlUrl: string;
  /** "completed", "not_planned", or null on older payloads. */
  stateReason: string | null;
}

export interface IssueLabeledEvent {
  kind: "issue_labeled";
  repository: string;
  number: number;
  title: string;
  htmlUrl: string;
  label: string;
}

export type WebhookEvent =
  | ReleaseEvent
  | PullRequestMergedEvent
  | SponsorshipEvent
  | IssueClosedEvent
  | IssueLabeledEvent;

/**
 * Narrows a delivery into an event the bot acts on, or null for the many
 * events it deliberately ignores. Returning null is the normal case: the
 * project feed exists to avoid dumping every GitHub event into Discord.
 */
export function parseEvent(eventName: string, payload: unknown): WebhookEvent | null {
  if (typeof payload !== "object" || payload === null) return null;
  const body = payload as Record<string, any>;

  switch (eventName) {
    case "release": {
      const release = body.release;
      const repository = body.repository?.name;
      if (!release || typeof repository !== "string") return null;
      // Only announce a release the moment it becomes visible.
      if (body.action !== "published" && body.action !== "released") return null;
      if (release.draft) return null;

      return {
        kind: "release",
        action: String(body.action),
        repository,
        releaseId: Number(release.id),
      };
    }

    case "pull_request": {
      const pr = body.pull_request;
      const repository = body.repository?.name;
      if (!pr || typeof repository !== "string") return null;
      if (body.action !== "closed" || !pr.merged || !pr.merged_at) return null;

      return {
        kind: "pull_request_merged",
        repository,
        number: Number(pr.number),
        title: String(pr.title),
        htmlUrl: String(pr.html_url),
        mergedAt: new Date(pr.merged_at),
        labels: Array.isArray(pr.labels)
          ? pr.labels
              .map((label: unknown) =>
                typeof label === "string" ? label : String((label as { name?: string })?.name ?? ""),
              )
              .filter((name: string) => name.length > 0)
          : [],
        author: pr.user ? { id: Number(pr.user.id), login: String(pr.user.login) } : null,
      };
    }

    case "sponsorship": {
      const sponsorship = body.sponsorship;
      if (!sponsorship?.sponsor) return null;

      return {
        kind: "sponsorship",
        action: String(body.action),
        accountId: String(sponsorship.sponsor.node_id ?? sponsorship.sponsor.id),
        login: sponsorship.sponsor.login ? String(sponsorship.sponsor.login) : null,
        monthlyAmountCents: Number(sponsorship.tier?.monthly_price_in_cents ?? 0),
        isOneTime: Boolean(sponsorship.tier?.is_one_time),
        // Anything other than an explicit "public" is treated as private.
        isPrivate: String(sponsorship.privacy_level ?? "private").toLowerCase() !== "public",
      };
    }

    case "issues": {
      const issue = body.issue;
      const repository = body.repository?.name;
      if (!issue || typeof repository !== "string") return null;
      // The issues event also fires for pull requests on some paths; a PR
      // masquerading as an issue carries a pull_request key.
      if (issue.pull_request) return null;

      if (body.action === "closed") {
        return {
          kind: "issue_closed",
          repository,
          number: Number(issue.number),
          title: String(issue.title),
          htmlUrl: String(issue.html_url),
          stateReason: issue.state_reason ? String(issue.state_reason) : null,
        };
      }

      if (body.action === "labeled" && body.label?.name) {
        return {
          kind: "issue_labeled",
          repository,
          number: Number(issue.number),
          title: String(issue.title),
          htmlUrl: String(issue.html_url),
          label: String(body.label.name),
        };
      }

      return null;
    }

    default:
      return null;
  }
}

/** Sponsorship actions that mean the sponsorship is no longer active. */
export function isSponsorshipEnding(action: string): boolean {
  return action === "cancelled";
}
