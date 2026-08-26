/**
 * Adding an answer to the documentation's FAQ.
 *
 * The FAQ already tells people to ask in Discord when it does not cover their
 * case, which makes the answer they get there the natural thing to fold back
 * in. This edits the Markdown in place rather than maintaining a second,
 * Discord-only archive that search engines would never see.
 */

export class FaqError extends Error {}

export interface FaqSection {
  title: string;
  /** Questions already answered under this heading. */
  questions: string[];
}

const SECTION = /^## (.+)$/gm;
const QUESTION = /^### (.+)$/gm;

/** Reads the section headings and their questions from the document. */
export function readSections(markdown: string): FaqSection[] {
  const sections: FaqSection[] = [];
  const matches = [...markdown.matchAll(SECTION)];

  matches.forEach((match, index) => {
    const start = match.index! + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1]!.index! : markdown.length;
    const body = markdown.slice(start, end);

    sections.push({
      title: match[1]!.trim(),
      questions: [...body.matchAll(QUESTION)].map((question) => question[1]!.trim()),
    });
  });

  return sections;
}

export interface FaqEntry {
  section: string;
  question: string;
  answer: string;
}

/**
 * Appends an entry to the end of its section.
 *
 * Entries are in a curated order rather than sorted, so a new one goes last
 * within its section — where it reads as an addition rather than a
 * rearrangement of somebody's deliberate sequence.
 */
export function insertEntry(markdown: string, entry: FaqEntry): string {
  const sections = readSections(markdown);
  const target = sections.find(
    (section) => section.title.toLowerCase() === entry.section.trim().toLowerCase(),
  );

  if (!target) {
    throw new FaqError(
      `${JSON.stringify(entry.section)} is not a section in the FAQ. ` +
        `Existing sections: ${sections.map((section) => section.title).join(", ")}.`,
    );
  }

  const question = normalizeQuestion(entry.question);

  const duplicate = sections
    .flatMap((section) => section.questions)
    .find((existing) => existing.toLowerCase() === question.toLowerCase());
  if (duplicate) {
    throw new FaqError(`The FAQ already answers "${duplicate}".`);
  }

  const matches = [...markdown.matchAll(SECTION)];
  const index = matches.findIndex((match) => match[1]!.trim() === target.title);
  const next = matches[index + 1];

  // The insertion point is the end of this section, which is either the next
  // heading or the end of the file.
  const boundary = next ? next.index! : markdown.length;
  const before = markdown.slice(0, boundary).replace(/\s*$/, "");
  const after = markdown.slice(boundary);

  const block = `### ${question}\n\n${entry.answer.trim()}`;

  // Sections are separated by a blank line throughout the document.
  return after ? `${before}\n\n${block}\n\n${after}` : `${before}\n\n${block}\n`;
}

/** Trims and ensures the heading reads as a question. */
export function normalizeQuestion(question: string): string {
  const trimmed = question.trim().replace(/^#+\s*/, "");
  if (!trimmed) throw new FaqError("The question cannot be empty.");

  return /[?.!]$/.test(trimmed) ? trimmed : `${trimmed}?`;
}

/**
 * Turns Discord formatting into something a Markdown document can carry.
 *
 * Discord and GitBook agree on most of it; the differences that matter are
 * user mentions, which mean nothing outside the server, and the way Discord
 * lets a code fence run to the end of a message without closing.
 */
export function cleanAnswer(content: string): string {
  let text = content.trim();

  // Unclosed fences would swallow everything after them once rendered.
  const fences = (text.match(/```/g) ?? []).length;
  if (fences % 2 === 1) text += "\n```";

  return text
    // <@123> and <@!123> carry no meaning outside Discord.
    .replace(/<@!?\d+>/g, "someone")
    // <#123> channel links likewise.
    .replace(/<#\d+>/g, "the channel")
    // Custom emoji render as raw markup in Markdown.
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .trim();
}
