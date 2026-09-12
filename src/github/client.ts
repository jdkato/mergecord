import { graphql } from "@octokit/graphql";
import { Octokit } from "@octokit/rest";

import type { MergecordConfig } from "../config/schema.js";
import { logger } from "../util/logger.js";

export interface ReleaseSummary {
  id: number;
  repository: string;
  tagName: string;
  name: string | null;
  body: string | null;
  htmlUrl: string;
  prerelease: boolean;
  draft: boolean;
  publishedAt: Date | null;
  author: { login: string; avatarUrl: string } | null;
}

/** Whether the token can read a configured third-party repository. */
export interface ExternalRepoAccess {
  /** The qualified `owner/name` form, as configured. */
  repository: string;
  readable: boolean;
  /** Why not, when it cannot be read. */
  reason: string | null;
}

export interface TopicRepository {
  fullName: string;
  description: string | null;
  url: string;
  stars: number;
}

export interface IssueSummary {
  repository: string;
  number: number;
  title: string;
  htmlUrl: string;
  labels: string[];
  createdAt: Date;
  comments: number;
}

export interface MergedPullRequest {
  repository: string;
  number: number;
  title: string;
  htmlUrl: string;
  mergedAt: Date;
  author: { id: number; login: string } | null;
}

export interface RepositoryStats {
  repository: string;
  openIssues: number;
  openPullRequests: number;
  stars: number;
}

const USER_AGENT = "mergecord";

/**
 * Wraps the GitHub REST and GraphQL APIs with the multi-repository behaviour
 * the bot needs: every read fans out across the configured repositories and
 * aggregates into a single project-level view.
 */
export class GitHubClient {
  private readonly rest: Octokit;
  private readonly gql: typeof graphql;
  private readonly org: string;
  private readonly sponsorsLogin: string;
  private readonly repos: string[];
  private readonly externalRepos: string[];
  /** Third-party repositories the most recent listing could not read. */
  private readonly externalFailures = new Set<string>();
  /** Those already reported as unreadable, so a standing failure is said once. */
  private readonly reportedUnreadable = new Set<string>();
  private readonly log = logger.child({ component: "github" });

  constructor(token: string, config: Pick<MergecordConfig, "github">) {
    this.rest = new Octokit({ auth: token, userAgent: USER_AGENT });
    this.gql = graphql.defaults({ headers: { authorization: `token ${token}`, "user-agent": USER_AGENT } });
    this.org = config.github.organization;
    this.sponsorsLogin = config.github.sponsorsAccount;
    this.repos = config.github.repositories;
    this.externalRepos = config.github.externalRepositories;
  }

  /**
   * Repositories whose merged pull requests are tracked.
   *
   * Project repositories are keyed by their bare name; third-party ones keep
   * their `owner/name` form, which is both how they are configured and how
   * they are told apart from the project's own.
   *
   * Contributions fan out this wide, and third-party releases reach the feed
   * as ecosystem news. The releases channel, issues, and statistics stay
   * project-only.
   */
  contributionTargets(): { owner: string; repo: string; key: string }[] {
    return [
      ...this.repos.map((repo) => ({ owner: this.org, repo, key: repo })),
      ...this.externalRepos.map((qualified) => {
        const [owner, repo] = qualified.split("/");
        return { owner: owner!, repo: repo!, key: qualified };
      }),
    ];
  }

  get repositories(): string[] {
    return [...this.repos];
  }

  get organization(): string {
    return this.org;
  }

  get externalRepositories(): string[] {
    return [...this.externalRepos];
  }

  /**
   * Third-party repositories the most recent release listing could not read.
   *
   * A repository that could not be read has not been seen, however many times
   * it has been asked for: callers that record having seen a repository need
   * to tell the two apart.
   */
  get unreadableExternalRepositories(): string[] {
    return [...this.externalFailures];
  }

  /** The account whose GitHub Sponsors are tracked; defaults to the organization. */
  get sponsorsAccount(): string {
    return this.sponsorsLogin;
  }

  /**
   * Runs a per-repository read across every configured repository. A failure
   * in one repository is logged and skipped rather than failing the whole
   * aggregate, so one misconfigured repo cannot silence the others.
   */
  private async fanOut<T>(label: string, fn: (repo: string) => Promise<T[]>): Promise<T[]> {
    const settled = await Promise.allSettled(this.repos.map((repo) => fn(repo)));
    const results: T[] = [];

    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled") {
        results.push(...outcome.value);
      } else {
        this.log.warn(`${label} failed for one repository`, {
          repository: this.repos[index],
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
      }
    });

    return results;
  }

  async getViewerLogin(): Promise<string> {
    const { data } = await this.rest.users.getAuthenticated();
    return data.login;
  }

  /** Followers of the sponsors account — the project's public face on GitHub. */
  async getFollowerCount(): Promise<number> {
    const { data } = await this.rest.users.getByUsername({ username: this.sponsorsLogin });
    return data.followers;
  }

  /**
   * Of the issues opened in the recent window, how many are already closed.
   *
   * Median time-to-close was tried first and rejected: it is dominated by
   * whichever old backlog happens to get closed in the window, so a cleanup
   * week reads as the project taking a year to respond. Counting only issues
   * opened recently asks the question a visitor means — does anything happen
   * to a new issue here — and totals come from search counts, two cheap
   * queries per repository.
   */
  async recentIssueResolution(windowDays = 90): Promise<{ opened: number; closed: number }> {
    const since = new Date(Date.now() - windowDays * 86_400_000).toISOString().slice(0, 10);

    // Multiple repo: qualifiers OR together, so a handful of batched queries
    // covers every repository. Per-repo fan-out was tried first and fell to
    // the search rate limit the day the repository list grew past a few.
    const total = { opened: 0, closed: 0 };
    for (const batch of chunkTerms(this.repos.map((repo) => `repo:${this.org}/${repo}`))) {
      const base = `${batch.join(" ")} type:issue created:>=${since}`;
      try {
        const opened = await this.rest.search.issuesAndPullRequests({ q: base, per_page: 1 });
        const closed = await this.rest.search.issuesAndPullRequests({ q: `${base} is:closed`, per_page: 1 });
        total.opened += opened.data.total_count;
        total.closed += closed.data.total_count;
      } catch (error) {
        this.log.warn("Measuring issue resolution failed for one batch", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return total;
  }

  /**
   * Pull requests merged into the project's own repositories inside a window,
   * with the people who wrote them.
   *
   * Asked of GitHub rather than counted from the bot's own tables, because
   * those record when the bot learned of something. A bot installed last week
   * has a table full of rows stamped last week, which is a fine claim about
   * the bot and a false one about the month.
   */
  async mergedPullRequestsBetween(
    start: Date,
    end: Date,
  ): Promise<{ total: number; authors: string[] }> {
    const window = `merged:${stamp(start)}..${stamp(new Date(end.getTime() - 1000))}`;
    const result = { total: 0, authors: new Set<string>() };

    for (const batch of chunkTerms(this.repos.map((repo) => `repo:${this.org}/${repo}`))) {
      const q = `${batch.join(" ")} type:pr is:merged ${window}`;
      try {
        let pages = 0;

        for await (const { data } of this.rest.paginate.iterator(
          this.rest.search.issuesAndPullRequests,
          { q, per_page: 100 },
        )) {
          for (const item of data) {
            result.total += 1;
            // A release bot opening its own pull requests is not a contributor.
            if (item.user && item.user.type !== "Bot" && !item.user.login.endsWith("[bot]")) {
              result.authors.add(item.user.login);
            }
          }

          // Search stops serving results past a thousand anyway, and a month
          // busy enough to reach this has a recap worth reading regardless of
          // whether the last few names made it.
          pages += 1;
          if (pages >= PAGE_BUDGET) break;
        }
      } catch (error) {
        this.log.warn("Listing the month's merged pull requests failed for one batch", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { total: result.total, authors: [...result.authors].sort((a, b) => a.localeCompare(b)) };
  }

  /**
   * Whether somebody had already landed a pull request in the project before
   * a given moment — the question "first-time contributor" actually asks, and
   * one the bot's own contribution table cannot answer: it holds the earliest
   * pull request the bot has seen, which for a long-standing contributor is
   * merely the most recent hundred.
   */
  async hasMergedPullRequestBefore(login: string, before: Date): Promise<boolean> {
    for (const batch of chunkTerms(this.repos.map((repo) => `repo:${this.org}/${repo}`))) {
      const q = `${batch.join(" ")} type:pr is:merged author:${login} merged:<${stamp(before)}`;
      try {
        const { data } = await this.rest.search.issuesAndPullRequests({ q, per_page: 1 });
        if (data.total_count > 0) return true;
      } catch (error) {
        // Unknown means "not new": crediting a first contribution that is not
        // one is the worse of the two mistakes.
        this.log.warn("Checking for earlier contributions failed", {
          login,
          error: error instanceof Error ? error.message : String(error),
        });
        return true;
      }
    }

    return false;
  }

  /**
   * Every label defined across the project's repositories, deduplicated
   * case-insensitively and sorted by how many repositories define them, so
   * the labels shared across the project surface first.
   */
  async listIssueLabels(): Promise<string[]> {
    const labels = await this.fanOut("Listing labels", async (repo) => {
      const { data } = await this.rest.issues.listLabelsForRepo({ owner: this.org, repo, per_page: 100 });
      return data.map((label) => label.name);
    });

    const counts = new Map<string, { name: string; repos: number }>();
    for (const name of labels) {
      const key = name.toLowerCase();
      const entry = counts.get(key) ?? { name, repos: 0 };
      entry.repos += 1;
      counts.set(key, entry);
    }

    return [...counts.values()]
      .sort((a, b) => b.repos - a.repos || a.name.localeCompare(b.name))
      .map((entry) => entry.name);
  }

  /** Every repository carrying a topic, for ecosystem discovery. */
  async listTopicRepositories(topic: string): Promise<TopicRepository[]> {
    const items = await this.rest.paginate(this.rest.search.repos, {
      q: `topic:${topic}`,
      per_page: 100,
    });

    return items.map((item) => ({
      fullName: item.full_name,
      description: item.description ?? null,
      url: item.html_url,
      stars: item.stargazers_count ?? 0,
    }));
  }

  /**
   * Most recent releases of the tracked third-party repositories, keyed by
   * their qualified owner/name form. These are ecosystem news, not project
   * news — callers route them to the feed, never the releases channel.
   */
  async listRecentExternalReleases(perRepo = 10): Promise<ReleaseSummary[]> {
    const settled = await Promise.allSettled(
      this.externalRepos.map(async (qualified) => {
        const [owner, repo] = qualified.split("/");
        const { data } = await this.rest.repos.listReleases({ owner: owner!, repo: repo!, per_page: perRepo });
        return data.map((release) => toReleaseSummary(qualified, release));
      }),
    );

    const releases: ReleaseSummary[] = [];
    settled.forEach((outcome, index) => {
      const repository = this.externalRepos[index]!;

      if (outcome.status === "fulfilled") {
        this.externalFailures.delete(repository);
        if (this.reportedUnreadable.delete(repository)) {
          this.log.info("Reading a third-party repository again", { repository });
        }
        releases.push(...outcome.value);
        return;
      }

      this.externalFailures.add(repository);

      // A repository the token cannot reach fails identically on every poll,
      // and a warning every fifteen minutes is a warning nobody reads. Say it
      // once, at a level that carries, and again only if it clears and
      // returns. Anything else may well be transient, so it stays a warning.
      if (isUnreachable(outcome.reason)) {
        if (!this.reportedUnreadable.has(repository)) {
          this.reportedUnreadable.add(repository);
          this.log.error(
            "Cannot read a third-party repository, so its releases will never reach the feed. " +
              "Third-party repositories have no webhook to fall back on: if the token cannot " +
              "read them, nothing announces them. Check that GITHUB_TOKEN reaches outside the " +
              "organization — a classic token with `repo` does; a fine-grained one scoped to " +
              "the organization does not — or remove the repository from external_repositories.",
            { repository, error: describe(outcome.reason) },
          );
        }
        return;
      }

      this.log.warn("Listing third-party releases failed for one repository", {
        repository,
        error: describe(outcome.reason),
      });
    });

    return releases.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
  }

  /**
   * Whether the token can actually read each third-party repository.
   *
   * Asked live rather than reported from the last poll, because the answer is
   * a property of the token rather than of anything this process remembers,
   * and because the person asking is usually changing the token.
   */
  async checkExternalAccess(): Promise<ExternalRepoAccess[]> {
    return Promise.all(
      this.externalRepos.map(async (qualified) => {
        const [owner, repo] = qualified.split("/");

        try {
          await this.rest.repos.get({ owner: owner!, repo: repo! });
          return { repository: qualified, readable: true, reason: null };
        } catch (error) {
          return { repository: qualified, readable: false, reason: describe(error) };
        }
      }),
    );
  }

  /** Most recent releases across every configured repository, newest first. */
  async listRecentReleases(perRepo = 10): Promise<ReleaseSummary[]> {
    const releases = await this.fanOut("Listing releases", async (repo) => {
      const { data } = await this.rest.repos.listReleases({
        owner: this.org,
        repo,
        per_page: perRepo,
      });
      return data.map((release) => toReleaseSummary(repo, release));
    });

    return releases.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
  }

  async getLatestRelease(repo: string): Promise<ReleaseSummary | null> {
    try {
      const { data } = await this.rest.repos.getLatestRelease({ owner: this.org, repo });
      return toReleaseSummary(repo, data);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  /** Open issues across every repository, optionally filtered by label. */
  async listOpenIssues(options: { labels?: string[]; perRepo?: number } = {}): Promise<IssueSummary[]> {
    const issues = await this.fanOut("Listing issues", async (repo) => {
      const { data } = await this.rest.issues.listForRepo({
        owner: this.org,
        repo,
        state: "open",
        per_page: options.perRepo ?? 20,
        sort: "updated",
        direction: "desc",
        ...(options.labels?.length ? { labels: options.labels.join(",") } : {}),
      });

      return data
        // The issues endpoint also returns pull requests; the bot wants issues.
        .filter((issue) => !issue.pull_request)
        .map((issue) => ({
          repository: repo,
          number: issue.number,
          title: issue.title,
          htmlUrl: issue.html_url,
          labels: issue.labels.map((label) => (typeof label === "string" ? label : (label.name ?? ""))),
          createdAt: new Date(issue.created_at),
          comments: issue.comments,
        }));
    });

    return issues.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  /**
   * Merged pull requests across every repository, newest first. Used by the
   * reconciler to rebuild contribution counts from the source of truth.
   */
  async listMergedPullRequests(options: { since?: Date; perRepo?: number } = {}): Promise<MergedPullRequest[]> {
    const perRepo = options.perRepo ?? 100;
    const targets = this.contributionTargets();

    const settled = await Promise.allSettled(
      targets.map(async (target) => {
        const merged: MergedPullRequest[] = [];

        for await (const { data } of this.rest.paginate.iterator(this.rest.pulls.list, {
          owner: target.owner,
          repo: target.repo,
          state: "closed",
          sort: "updated",
          direction: "desc",
          per_page: 100,
        })) {
          for (const pr of data) {
            if (!pr.merged_at) continue;
            const mergedAt = new Date(pr.merged_at);
            if (options.since && mergedAt < options.since) continue;

            merged.push({
              repository: target.key,
              number: pr.number,
              title: pr.title,
              htmlUrl: pr.html_url,
              mergedAt,
              author: pr.user ? { id: pr.user.id, login: pr.user.login } : null,
            });
          }

          if (merged.length >= perRepo) break;
          // `sort: updated` is not merge order, so an early exit on `since`
          // would be wrong; the loop stops on the page budget instead.
        }

        return merged;
      }),
    );

    const results: MergedPullRequest[] = [];
    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled") {
        results.push(...outcome.value);
      } else {
        // A third-party repository can be renamed or made private without
        // warning; that must not stop the project's own history syncing.
        this.log.warn("Listing merged pull requests failed for one repository", {
          repository: targets[index]?.key,
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
      }
    });

    return results;
  }

  async getRepositoryStats(): Promise<RepositoryStats[]> {
    return this.fanOut("Fetching repository stats", async (repo) => {
      const { data } = await this.rest.repos.get({ owner: this.org, repo });
      const { data: pulls } = await this.rest.pulls.list({
        owner: this.org,
        repo,
        state: "open",
        per_page: 1,
      });

      return [
        {
          repository: repo,
          // GitHub's `open_issues_count` includes pull requests, so subtract them.
          openIssues: Math.max(0, data.open_issues_count - pulls.length),
          openPullRequests: pulls.length,
          stars: data.stargazers_count,
        },
      ];
    });
  }

  /** Exchanges a GitHub user ID for its current login, or null if unknown. */
  async getUserById(id: number): Promise<{ id: number; login: string } | null> {
    try {
      const { data } = await this.rest.request("GET /user/{account_id}", { account_id: id });
      return { id: Number(data.id), login: data.login };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  /** Reads a text file from a repository at its default branch. */
  async getFileContents(repo: string, path: string): Promise<string> {
    const { data } = await this.rest.repos.getContent({ owner: this.org, repo, path });

    if (Array.isArray(data) || data.type !== "file" || typeof data.content !== "string") {
      throw new Error(`${repo}/${path} is not a file`);
    }

    return Buffer.from(data.content, data.encoding as BufferEncoding).toString("utf8");
  }

  /**
   * Opens an issue. Unlike every other call here this writes to GitHub, so it
   * needs a token with issue write access.
   */
  async createIssue(issue: {
    repository: string;
    title: string;
    body: string;
    labels: string[];
  }): Promise<{ number: number; htmlUrl: string }> {
    const { data } = await this.rest.issues.create({
      owner: this.org,
      repo: issue.repository,
      title: issue.title,
      body: issue.body,
      ...(issue.labels.length > 0 ? { labels: issue.labels } : {}),
    });

    return { number: data.number, htmlUrl: data.html_url };
  }

  /** Reads a file along with the blob SHA needed to update it. */
  async getFileWithSha(repo: string, path: string): Promise<{ content: string; sha: string }> {
    const { data } = await this.rest.repos.getContent({ owner: this.org, repo, path });

    if (Array.isArray(data) || data.type !== "file" || typeof data.content !== "string") {
      throw new Error(`${repo}/${path} is not a file`);
    }

    return {
      content: Buffer.from(data.content, data.encoding as BufferEncoding).toString("utf8"),
      sha: data.sha,
    };
  }

  /**
   * Opens a pull request changing a single file.
   *
   * The branch is cut from the repository's default branch at its current
   * head, so the change is always proposed against what is actually there.
   */
  async openPullRequest(options: {
    repo: string;
    path: string;
    content: string;
    /** Blob SHA the change is based on; GitHub rejects a stale one. */
    sha: string;
    branch: string;
    title: string;
    body: string;
    commitMessage: string;
  }): Promise<{ number: number; htmlUrl: string }> {
    const { data: repository } = await this.rest.repos.get({ owner: this.org, repo: options.repo });
    const base = repository.default_branch;

    const { data: ref } = await this.rest.git.getRef({
      owner: this.org,
      repo: options.repo,
      ref: `heads/${base}`,
    });

    await this.rest.git.createRef({
      owner: this.org,
      repo: options.repo,
      ref: `refs/heads/${options.branch}`,
      sha: ref.object.sha,
    });

    await this.rest.repos.createOrUpdateFileContents({
      owner: this.org,
      repo: options.repo,
      path: options.path,
      message: options.commitMessage,
      content: Buffer.from(options.content, "utf8").toString("base64"),
      sha: options.sha,
      branch: options.branch,
    });

    const { data: pull } = await this.rest.pulls.create({
      owner: this.org,
      repo: options.repo,
      title: options.title,
      body: options.body,
      head: options.branch,
      base,
    });

    return { number: pull.number, htmlUrl: pull.html_url };
  }

  /** Raw GraphQL access, used by the Sponsors integration. */
  async graphqlQuery<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    return this.gql<T>(query, variables);
  }
}

function toReleaseSummary(
  repository: string,
  release: {
    id: number;
    tag_name: string;
    name?: string | null;
    body?: string | null;
    html_url: string;
    prerelease: boolean;
    draft: boolean;
    published_at?: string | null;
    author?: { login: string; avatar_url: string } | null;
  },
): ReleaseSummary {
  return {
    id: release.id,
    repository,
    tagName: release.tag_name,
    name: release.name ?? null,
    body: release.body ?? null,
    htmlUrl: release.html_url,
    prerelease: release.prerelease,
    draft: release.draft,
    publishedAt: release.published_at ? new Date(release.published_at) : null,
    author: release.author ? { login: release.author.login, avatarUrl: release.author.avatar_url } : null,
  };
}

function isNotFound(error: unknown): boolean {
  return statusOf(error) === 404;
}

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null || !("status" in error)) return null;
  return typeof error.status === "number" ? error.status : null;
}

/**
 * Whether a failed read will keep failing.
 *
 * A repository the token cannot see answers 404 rather than 403 — GitHub does
 * not confirm the existence of anything you are not allowed to read — so the
 * two are the same answer for this purpose, as is an outright rejected
 * credential. Everything else (rate limits, 5xx, a dropped connection) is the
 * kind of failure the next poll may well not have.
 */
export function isUnreachable(error: unknown): boolean {
  const status = statusOf(error);
  return status === 401 || status === 403 || status === 404;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** How many pages of search results one recap query is willing to walk. */
const PAGE_BUDGET = 5;

/** Search reads ISO timestamps; the milliseconds are noise it does not want. */
function stamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Groups search terms into batches that stay inside GitHub's 256-character
 * query limit, leaving room for the qualifiers appended after them.
 */
export function chunkTerms(terms: string[], budget = 180): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let length = 0;

  for (const term of terms) {
    if (current.length > 0 && length + term.length + 1 > budget) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(term);
    length += term.length + 1;
  }

  if (current.length > 0) chunks.push(current);
  return chunks;
}
