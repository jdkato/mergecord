import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { cleanAnswer, FaqError, insertEntry, normalizeQuestion, readSections } from "./document.js";

const DOC = `# FAQ

Answers to questions users ask most often.

## Scopes and markup

### When should I use the \`raw\` scope?

Only when a rule needs to match markup syntax itself.

### Why doesn't my rule skip code blocks?

Because \`raw\` bypasses the processing that skips them.

## Writing rules

### How do I disable a single rule?

Set its level to \`NO\`.
`;

describe("readSections", () => {
  it("reads every section and its questions", () => {
    const sections = readSections(DOC);

    assert.deepEqual(
      sections.map((section) => section.title),
      ["Scopes and markup", "Writing rules"],
    );
    assert.equal(sections[0]?.questions.length, 2);
    assert.deepEqual(sections[1]?.questions, ["How do I disable a single rule?"]);
  });

  it("returns nothing for a document with no sections", () => {
    assert.deepEqual(readSections("# FAQ\n\nJust prose.\n"), []);
  });
});

describe("insertEntry", () => {
  const entry = {
    section: "Writing rules",
    question: "How do I match a phrase across lines?",
    answer: "Use a `sequence` rule.",
  };

  it("appends to the end of the named section", () => {
    const result = insertEntry(DOC, entry);
    const sections = readSections(result);

    assert.deepEqual(sections[1]?.questions, [
      "How do I disable a single rule?",
      "How do I match a phrase across lines?",
    ]);
    // The other section is untouched.
    assert.equal(sections[0]?.questions.length, 2);
  });

  it("inserts into a middle section without disturbing the next one", () => {
    const result = insertEntry(DOC, { ...entry, section: "Scopes and markup" });

    assert.match(result, /Because `raw` bypasses[\s\S]*### How do I match a phrase across lines\?/);
    assert.match(result, /### How do I match a phrase across lines\?[\s\S]*## Writing rules/);
  });

  it("keeps one blank line between blocks", () => {
    const result = insertEntry(DOC, entry);

    assert.doesNotMatch(result, /\n{3,}/);
    assert.ok(result.endsWith("\n"));
  });

  it("matches the section case-insensitively", () => {
    assert.doesNotThrow(() => insertEntry(DOC, { ...entry, section: "writing RULES" }));
  });

  it("names the real sections when given one that does not exist", () => {
    assert.throws(
      () => insertEntry(DOC, { ...entry, section: "Nonsense" }),
      /Existing sections: Scopes and markup, Writing rules/,
    );
  });

  it("refuses a question the FAQ already answers, in any section", () => {
    assert.throws(
      () => insertEntry(DOC, { ...entry, question: "How do I disable a single rule?" }),
      /already answers/,
    );
    assert.throws(
      () => insertEntry(DOC, { ...entry, question: "when should I use the `raw` scope?" }),
      /already answers/,
    );
  });
});

describe("normalizeQuestion", () => {
  it("adds a question mark when there is no terminal punctuation", () => {
    assert.equal(normalizeQuestion("How do I lint YAML"), "How do I lint YAML?");
  });

  it("leaves existing punctuation alone", () => {
    assert.equal(normalizeQuestion("Can Vale lint a URL?"), "Can Vale lint a URL?");
    assert.equal(normalizeQuestion("Vale ignores my rule."), "Vale ignores my rule.");
  });

  it("strips a heading marker somebody pasted in", () => {
    assert.equal(normalizeQuestion("### How do I lint YAML?"), "How do I lint YAML?");
  });

  it("rejects an empty question", () => {
    assert.throws(() => normalizeQuestion("   "), FaqError);
  });
});

describe("cleanAnswer", () => {
  it("closes a code fence Discord let run to the end of the message", () => {
    // An unclosed fence would swallow the rest of the document once rendered.
    const cleaned = cleanAnswer("Try this:\n```yaml\nextends: existence");

    assert.equal((cleaned.match(/```/g) ?? []).length, 2);
    assert.ok(cleaned.endsWith("```"));
  });

  it("leaves balanced fences alone", () => {
    const answer = "Try:\n```yaml\nextends: existence\n```";
    assert.equal(cleanAnswer(answer), answer);
  });

  it("replaces mentions that mean nothing outside Discord", () => {
    assert.equal(cleanAnswer("As <@123> said"), "As someone said");
    assert.equal(cleanAnswer("As <@!123> said"), "As someone said");
    assert.equal(cleanAnswer("See <#456>"), "See the channel");
  });

  it("turns custom emoji into plain shortcodes", () => {
    assert.equal(cleanAnswer("nice <:vale:123>"), "nice :vale:");
    assert.equal(cleanAnswer("nice <a:spin:123>"), "nice :spin:");
  });

  it("preserves ordinary Markdown", () => {
    const answer = "Use `sequence`. See [docs](https://example.com).\n\n- one\n- two";
    assert.equal(cleanAnswer(answer), answer);
  });
});

describe("the real Vale FAQ", () => {
  const path = "/home/user/vale-cli/vale.sh/docs/guides/faq.md";

  const load = (t: { skip(reason: string): void }): string | null => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      t.skip("vale-cli/vale.sh is not checked out");
      return null;
    }
  };

  it("reads its sections and questions", (t) => {
    const markdown = load(t);
    if (!markdown) return;

    const sections = readSections(markdown);
    assert.deepEqual(
      sections.map((section) => section.title),
      [
        "Scopes and markup",
        "Writing rules",
        "Vocabularies and spelling",
        "Configuration and packages",
        "CI and editors",
        "Other",
      ],
    );
    assert.equal(sections.reduce((sum, section) => sum + section.questions.length, 0), 48);
  });

  it("adds one entry without disturbing the rest", (t) => {
    const markdown = load(t);
    if (!markdown) return;

    const result = insertEntry(markdown, {
      section: "CI and editors",
      question: "How do I cache Vale in CI?",
      answer: "Cache the `StylesPath` directory between runs.",
    });

    const before = readSections(markdown);
    const after = readSections(result);

    assert.equal(after.length, before.length);
    assert.equal(
      after.reduce((sum, section) => sum + section.questions.length, 0),
      49,
    );

    // Everything that was there is still there, in the same order.
    for (const [index, section] of before.entries()) {
      assert.deepEqual(
        after[index]!.questions.slice(0, section.questions.length),
        section.questions,
        section.title,
      );
    }
  });
});
