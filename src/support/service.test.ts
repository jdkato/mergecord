import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findUnanswered, type SweepMessage } from "./service.js";

const HOUR = 60 * 60 * 1000;
const now = new Date("2026-08-27T12:00:00Z");

const message = (overrides: Partial<SweepMessage>): SweepMessage => ({
  id: "q1",
  authorId: "alice",
  authorIsBot: false,
  createdAt: new Date(now.getTime() - 6 * HOUR),
  referencedMessageId: null,
  hasThreadReplies: false,
  reactions: [],
  ...overrides,
});

describe("findUnanswered", () => {
  it("surfaces an old question nothing has touched", () => {
    assert.equal(findUnanswered([message({})], 4 * HOUR, now).length, 1);
  });

  it("leaves young questions alone", () => {
    assert.equal(findUnanswered([message({ createdAt: new Date(now.getTime() - HOUR) })], 4 * HOUR, now).length, 0);
  });

  it("treats a reply as an answer", () => {
    const messages = [
      message({}),
      message({ id: "a1", authorId: "bob", referencedMessageId: "q1", createdAt: new Date(now.getTime() - HOUR) }),
    ];
    assert.equal(findUnanswered(messages, 4 * HOUR, now).length, 0);
  });

  it("treats a thread with messages, or a resolving reaction, as an answer", () => {
    assert.equal(findUnanswered([message({ hasThreadReplies: true })], 4 * HOUR, now).length, 0);
    assert.equal(findUnanswered([message({ reactions: ["✅"] })], 4 * HOUR, now).length, 0);
  });

  it("does not treat a later unrelated message as an answer", () => {
    const messages = [
      message({}),
      message({ id: "m2", authorId: "bob", createdAt: new Date(now.getTime() - HOUR) }),
    ];
    const waiting = findUnanswered(messages, 4 * HOUR, now);
    assert.deepEqual(waiting.map((m) => m.id), ["q1"]);
  });

  it("ignores bots and ancient history", () => {
    assert.equal(findUnanswered([message({ authorIsBot: true })], 4 * HOUR, now).length, 0);
    assert.equal(
      findUnanswered([message({ createdAt: new Date(now.getTime() - 72 * HOUR) })], 4 * HOUR, now).length,
      0,
    );
  });
});
