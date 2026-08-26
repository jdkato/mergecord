import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import type { BotContext } from "../discord/context.js";
import { createHttpServer, escapeHtml } from "./server.js";

const SECRET = "s3cret";

/** Only the rejection paths are exercised, which never touch the context. */
const stubContext = { linking: null } as unknown as BotContext;

describe("escapeHtml", () => {
  it("neutralises markup", () => {
    assert.equal(escapeHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("escapes ampersands before anything else", () => {
    assert.equal(escapeHtml("&lt;"), "&amp;lt;");
  });

  it("escapes single quotes", () => {
    assert.equal(escapeHtml("it's"), "it&#39;s");
  });
});

describe("http server", () => {
  let base: string;
  let server: ReturnType<typeof createHttpServer>;

  before(async () => {
    server = createHttpServer({ ctx: stubContext, webhookSecret: SECRET });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  const post = (body: string, headers: Record<string, string>) =>
    fetch(`${base}/webhooks/github`, { method: "POST", body, headers });

  const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

  it("serves a health check", async () => {
    const response = await fetch(`${base}/healthz`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "ok");
  });

  it("404s an unknown path", async () => {
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  });

  it("rejects a webhook with no signature", async () => {
    const response = await post('{"action":"published"}', { "x-github-event": "release" });
    assert.equal(response.status, 401);
  });

  it("rejects a webhook signed with the wrong secret", async () => {
    const body = '{"action":"published"}';
    const wrong = `sha256=${createHmac("sha256", "other").update(body).digest("hex")}`;
    const response = await post(body, { "x-github-event": "release", "x-hub-signature-256": wrong });
    assert.equal(response.status, 401);
  });

  it("rejects a body that does not match its signature", async () => {
    const response = await post('{"action":"deleted"}', {
      "x-github-event": "release",
      "x-hub-signature-256": sign('{"action":"published"}'),
    });
    assert.equal(response.status, 401);
  });

  it("accepts a correctly signed delivery it acts on", async () => {
    const body = JSON.stringify({
      action: "published",
      repository: { name: "vale" },
      release: { id: 1, draft: false },
    });

    // The handler runs after the response; a release the stub cannot read back
    // is logged and dropped, which is the point of reconciliation.
    const response = await post(body, {
      "x-github-event": "release",
      "x-hub-signature-256": sign(body),
    });
    assert.equal(response.status, 202);
    assert.equal(await response.text(), "Accepted");
  });

  it("acknowledges but ignores an event it does not act on", async () => {
    const body = JSON.stringify({ action: "created", comment: {} });
    const response = await post(body, {
      "x-github-event": "issue_comment",
      "x-hub-signature-256": sign(body),
    });

    assert.equal(response.status, 202);
    assert.equal(await response.text(), "Ignored");
  });

  it("rejects malformed JSON that is otherwise correctly signed", async () => {
    const body = "{not json";
    const response = await post(body, {
      "x-github-event": "release",
      "x-hub-signature-256": sign(body),
    });
    assert.equal(response.status, 400);
  });

  it("reports that linking is unconfigured rather than erroring", async () => {
    const response = await fetch(`${base}/oauth/github/callback?state=a&code=b`);
    assert.equal(response.status, 503);
  });
});

describe("http server without a webhook secret", () => {
  let base: string;
  let server: ReturnType<typeof createHttpServer>;

  before(async () => {
    server = createHttpServer({ ctx: stubContext, webhookSecret: null });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });

  it("refuses deliveries rather than trusting them unverified", async () => {
    const response = await fetch(`${base}/webhooks/github`, {
      method: "POST",
      body: "{}",
      headers: { "x-github-event": "release" },
    });
    assert.equal(response.status, 503);
  });
});
