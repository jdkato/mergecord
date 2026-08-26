import type { GitHubClient } from "./client.js";

/**
 * Creating issues from Discord.
 *
 * This is the first thing Forgecord writes to GitHub rather than reads, so it
 * needs a token with issue write access. A read-only token is a configuration
 * mistake worth naming precisely rather than surfacing as a bare 403.
 */

export class IssueCreationError extends Error {
  /** True when the failure is the operator's to fix, not the user's. */
  readonly isConfigurationProblem: boolean;

  constructor(message: string, isConfigurationProblem = false) {
    super(message);
    this.isConfigurationProblem = isConfigurationProblem;
  }
}

export interface CreatedIssue {
  number: number;
  htmlUrl: string;
  repository: string;
}

export interface NewIssue {
  repository: string;
  title: string;
  body: string;
  labels: string[];
}

export async function createIssue(client: GitHubClient, issue: NewIssue): Promise<CreatedIssue> {
  if (!client.repositories.includes(issue.repository)) {
    throw new IssueCreationError(
      `${issue.repository} is not one of the configured repositories.`,
    );
  }

  try {
    const created = await client.createIssue(issue);
    return { number: created.number, htmlUrl: created.htmlUrl, repository: issue.repository };
  } catch (error) {
    throw translate(error, issue.repository);
  }
}

function translate(error: unknown, repository: string): IssueCreationError {
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : null;

  switch (status) {
    case 401:
      return new IssueCreationError(
        "GitHub rejected the bot's credentials. Check that GITHUB_TOKEN is valid.",
        true,
      );
    case 403:
      return new IssueCreationError(
        "The bot's GitHub token is not allowed to open issues. Escalation needs a token with " +
          "write access to issues, which is more than the rest of Forgecord requires.",
        true,
      );
    case 404:
      return new IssueCreationError(
        `The bot cannot see ${repository}. Either the repository name is wrong or its token lacks access.`,
        true,
      );
    case 410:
      return new IssueCreationError(`Issues are disabled on ${repository}.`, true);
    case 422:
      return new IssueCreationError(
        "GitHub rejected the issue. A label in the escalation config may not exist on this repository.",
        true,
      );
    default:
      return new IssueCreationError(
        `Could not create the issue: ${error instanceof Error ? error.message : String(error)}`,
      );
  }
}

/** Discord message content, formatted as a quoted issue body. */
export function buildIssueBody(options: {
  content: string;
  author: string;
  channelName: string | null;
  messageUrl: string | null;
  escalatedBy: string;
}): string {
  const sections: string[] = [];

  if (options.content.trim()) {
    // Quoting keeps someone else's words visibly theirs rather than reading as
    // the issue author's own report.
    sections.push(
      options.content
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n"),
    );
  }

  const origin = options.channelName
    ? `Raised by ${options.author} in #${options.channelName} on Discord`
    : `Raised by ${options.author} on Discord`;

  sections.push(
    options.messageUrl ? `${origin}: [original message](${options.messageUrl})` : `${origin}.`,
  );

  sections.push(`Escalated by ${options.escalatedBy}.`);

  return sections.join("\n\n");
}
