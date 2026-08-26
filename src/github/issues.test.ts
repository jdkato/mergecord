import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildIssueBody, createIssue, IssueCreationError } from "./issues.js";
import type { GitHubClient } from "./client.js";

/** Minimal stand-in; createIssue only touches these two members. */
function stubClient(behaviour: {
  repositories?: string[];
  create?: () => Promise<{ number: number; htmlUrl: string }>;
}): GitHubClient {
  return {
    repositories: behaviour.repositories ?? ["vale", "vale-ls"],
    createIssue:
      behaviour.create ?? (async () => ({ number: 1, htmlUrl: "https://github.com/o/r/issues/1" })),
  } as unknown as GitHubClient;
}

const failWith = (status: number) => async () => {
  throw Object.assign(new Error(`HTTP ${status}`), { status });
};

describe("createIssue", () => {
  it("returns the created issue", async () => {
    const issue = await createIssue(stubClient({}), {
      repository: "vale",
      title: "Add support for XYZ",
      body: "…",
      labels: [],
    });

    assert.deepEqual(issue, {
      number: 1,
      htmlUrl: "https://github.com/o/r/issues/1",
      repository: "vale",
    });
  });

  it("refuses a repository outside the configured set", async () => {
    await assert.rejects(
      () => createIssue(stubClient({}), { repository: "other", title: "t", body: "b", labels: [] }),
      /not one of the configured repositories/,
    );
  });

  it("names a read-only token rather than surfacing a bare 403", async () => {
    // This is the single most likely misconfiguration, since every other part
    // of the bot works with a read-only token.
    await assert.rejects(
      () =>
        createIssue(stubClient({ create: failWith(403) }), {
          repository: "vale",
          title: "t",
          body: "b",
          labels: [],
        }),
      (error: unknown) => {
        assert.ok(error instanceof IssueCreationError);
        assert.equal(error.isConfigurationProblem, true);
        assert.match(error.message, /write access to issues/);
        return true;
      },
    );
  });

  it("distinguishes the operator's problems from the user's", async () => {
    const operatorFailures = [401, 403, 404, 410, 422];

    for (const status of operatorFailures) {
      await assert.rejects(
        () =>
          createIssue(stubClient({ create: failWith(status) }), {
            repository: "vale",
            title: "t",
            body: "b",
            labels: [],
          }),
        (error: unknown) => {
          assert.ok(error instanceof IssueCreationError, `status ${status}`);
          assert.equal(error.isConfigurationProblem, true, `status ${status}`);
          return true;
        },
      );
    }
  });

  it("treats an unrecognised failure as not the operator's fault", async () => {
    await assert.rejects(
      () =>
        createIssue(stubClient({ create: failWith(500) }), {
          repository: "vale",
          title: "t",
          body: "b",
          labels: [],
        }),
      (error: unknown) => {
        assert.ok(error instanceof IssueCreationError);
        assert.equal(error.isConfigurationProblem, false);
        return true;
      },
    );
  });
});

describe("buildIssueBody", () => {
  const base = {
    content: "We should support XYZ",
    author: "alice",
    channelName: "ideas",
    messageUrl: "https://discord.com/channels/1/2/3",
    escalatedBy: "maintainer",
  };

  it("quotes the original message so the words stay visibly theirs", () => {
    const body = buildIssueBody(base);
    assert.match(body, /^> We should support XYZ/);
  });

  it("quotes every line of a multi-line message", () => {
    const body = buildIssueBody({ ...base, content: "line one\nline two" });
    assert.match(body, /> line one\n> line two/);
  });

  it("credits the original author and the escalating maintainer separately", () => {
    const body = buildIssueBody(base);
    assert.match(body, /Raised by alice in #ideas/);
    assert.match(body, /Escalated by maintainer/);
  });

  it("omits the Discord link when linking back is disabled", () => {
    const body = buildIssueBody({ ...base, messageUrl: null });
    assert.doesNotMatch(body, /discord\.com/);
    assert.match(body, /Raised by alice in #ideas on Discord\./);
  });

  it("handles a message with no readable channel name", () => {
    const body = buildIssueBody({ ...base, channelName: null });
    assert.match(body, /Raised by alice on Discord/);
  });

  it("still produces a usable body for an empty message", () => {
    const body = buildIssueBody({ ...base, content: "   " });
    assert.doesNotMatch(body, /^>/m);
    assert.match(body, /Raised by alice/);
  });
});
