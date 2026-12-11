import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  MessageFlags,
  type APIEmbedField,
} from "discord.js";

import type { MergecordConfig } from "../config/schema.js";
import type { ContributorProfile } from "../contributors/service.js";
import type { IssueSummary, ReleaseSummary } from "../github/client.js";
import type { MonthlyRecap } from "../store/types.js";
import { sponsorLabel, type PublicSponsor, type SponsorSummary, type SpotlightEntry } from "../sponsors/service.js";

/** Discord's hard limits; exceeding either is a 400 from the API. */
const DESCRIPTION_LIMIT = 4096;
const FIELD_VALUE_LIMIT = 1024;

const COLORS = {
  release: 0x5865f2,
  contributor: 0x57f287,
  sponsor: 0xeb459e,
  info: 0x5865f2,
} as const;

export function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // Leave room for the ellipsis and try to break on a line boundary.
  const slice = text.slice(0, limit - 1);
  const lastBreak = slice.lastIndexOf("\n");
  const cut = lastBreak > limit * 0.6 ? slice.slice(0, lastBreak) : slice;
  return `${cut}…`;
}



/**
 * A bare GitHub URL to a pull request, issue, commit, comparison or release
 * tag — not one already serving as a link's target or wrapped in <>.
 */
const GITHUB_URL =
  /(?<!\]\(|<)https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues|commit|compare|releases\/tag)\/([^\s<>)\]]*[^\s<>)\].,;:!?])/g;

/**
 * The text GitHub itself would show for the URL: #115 for a pull request or
 * issue in the release's own repository and owner/name#115 elsewhere, a short
 * hash for a commit, the range for a comparison, the tag for a release.
 */
function prettyGitHubLink(name: string, kind: string, ref: string, fullName: string): string | null {
  const here = name.toLowerCase() === fullName.toLowerCase();
  switch (kind) {
    case "pull":
    case "issues": {
      const number = /^(\d+)/.exec(ref)?.[1];
      if (!number) return null;
      return here ? `#${number}` : `${name}#${number}`;
    }
    case "commit": {
      const sha = /^([0-9a-f]{7,40})\b/i.exec(ref)?.[1];
      return sha ? `\`${sha.slice(0, 7)}\`` : null;
    }
    case "compare":
      return here ? ref : `${name} ${ref}`;
    case "releases/tag":
      return here ? ref : `${name} ${ref}`;
    default:
      return null;
  }
}

/**
 * GitHub renders issue references, @mentions and bare commit hashes as links
 * on its own site; Discord shows a release body as the raw text. This adds
 * the links — outside code, and only where the reference is unambiguous:
 * #123 anywhere, @user where it cannot be an email or part of a URL, hashes
 * only at the start of a changelog line. Bare GitHub URLs to pull requests,
 * issues, commits, comparisons and tags become the short form GitHub shows.
 *
 * `repository` may be qualified (owner/name), as third-party repositories
 * are; `owner` then goes unused.
 */
export function linkifyReleaseNotes(body: string, owner: string, repository: string): string {
  const fullName = repository.includes("/") ? repository : `${owner}/${repository}`;
  const repoUrl = `https://github.com/${fullName}`;

  // Odd segments are code (fenced or inline) and pass through untouched.
  return body
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(GITHUB_URL, (url: string, name: string, kind: string, ref: string) => {
          const label = prettyGitHubLink(name, kind, ref, fullName);
          return label ? `[${label}](${url})` : url;
        })
        .replace(/(^|[\s(])#(\d+)\b/g, (_match, pre: string, num: string) => `${pre}[#${num}](${repoUrl}/issues/${num})`)
        // A login is alphanumerics and single hyphens, at most 39 long. An @
        // after a word character is an email; after / or [ it is inside a URL
        // or a link already written; before a / it is an npm scope.
        .replace(
          /(^|[^\w/\[@])@([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})(?!\w|-[A-Za-z0-9]|\/)/g,
          (_match, pre: string, login: string) => `${pre}[@${login}](https://github.com/${login})`,
        )
        .replace(/^([ \t]*[-*]?[ \t]*)([0-9a-f]{7,40})\b/gm, (match, pre: string, sha: string) =>
          // Hex-looking words exist; a real hash has at least one digit.
          /\d/.test(sha) ? `${pre}[\`${sha.slice(0, 7)}\`](${repoUrl}/commit/${sha})` : match,
        );
    })
    .join("");
}

/**
 * "repo tag — name", except when the name is just the tag again: releases
 * titled after their own version would otherwise read "v3.19.0 — v3.19.0".
 */
export function releaseTitle(release: Pick<ReleaseSummary, "repository" | "tagName" | "name">): string {
  const base = `${release.repository} ${release.tagName}`;
  const name = release.name?.trim();
  if (!name || name.toLowerCase() === release.tagName.toLowerCase()) return base;
  return `${base} — ${name}`;
}

export function releaseEmbed(config: MergecordConfig, release: ReleaseSummary): EmbedBuilder {
  const title = releaseTitle(release);

  const embed = new EmbedBuilder()
    .setColor(COLORS.release)
    .setTitle(truncate(title, 256))
    .setURL(release.htmlUrl)
    .setFooter({ text: release.prerelease ? `${config.project.name} · prerelease` : config.project.name });

  const { images, rest } = releaseNotes(release.body ?? "");
  if (images[0]) embed.setImage(images[0].url);
  if (rest) {
    const body = linkifyReleaseNotes(rest, config.github.organization, release.repository);
    embed.setDescription(truncate(body, DESCRIPTION_LIMIT));
  }
  if (release.publishedAt) embed.setTimestamp(release.publishedAt);
  if (release.author) {
    embed.setAuthor({
      name: release.author.login,
      url: `https://github.com/${release.author.login}`,
      iconURL: release.author.avatarUrl,
    });
  }

  return embed;
}


/** Wraps a container as the payload a V2 announcement send expects. */
export function v2Payload(container: ContainerBuilder): {
  components: ContainerBuilder[];
  flags: MessageFlags.IsComponentsV2;
} {
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

/**
 * The shape every feed announcement shares: content, then a quiet footer —
 * with the subject's GitHub avatar beside the content when there is one.
 */
function announcementView(color: number, content: string, footer: string, thumbnailUrl?: string): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(color);

  if (thumbnailUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnailUrl)),
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  }

  return container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer}`));
}

/** GitHub serves every account's avatar at a stable, tokenless URL. */
function githubAvatar(login: string): string {
  return `https://github.com/${login}.png?size=128`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

const attribute = (tag: string, name: string): string =>
  new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1] ?? "";

const unescapeHtml = (text: string): string =>
  text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_match, name: string) => ENTITIES[name]!);

/**
 * Release notes written for GitHub can hold HTML: a table of posts, a folded
 * block, a comment that marks a section. Discord shows all of it as text.
 * This rewrites the HTML as the Markdown Discord renders, and returns the
 * images apart, since a card shows those as media.
 */
export function htmlToMarkdown(body: string): { text: string; images: { url: string; alt: string }[] } {
  const images: { url: string; alt: string }[] = [];

  // Odd segments are code (fenced or inline) and pass through untouched.
  const text = body
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<img\b[^>]*>/gi, (tag) => {
          const url = attribute(tag, "src");
          if (url.startsWith("https://")) images.push({ url, alt: unescapeHtml(attribute(tag, "alt")) });
          return "";
        })
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/?(?:b|strong)>/gi, "**")
        .replace(/<\/?(?:i|em)>/gi, "*")
        .replace(/<\/?code>/gi, "`")
        .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs: string, label: string) => {
          const href = attribute(attrs, "href");
          // A link that held only an image has nothing left to show.
          return label.trim() && href ? `[${label.trim()}](${href})` : label.trim();
        })
        .replace(/<summary>([\s\S]*?)<\/summary>/gi, (_match, label: string) => `**${label.trim()}**\n`)
        // A cell is a line of its row, and a row is a paragraph.
        .replace(/<\/t[dh]>/gi, "\n")
        .replace(/<\/tr>/gi, "\n")
        .replace(/<\/?(?:table|thead|tbody|tr|td|th|details|p|div)\b[^>]*>/gi, "")
        .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, unescapeHtml)
        .replace(/[ \t]+\n/g, "\n");
    })
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text, images };
}

/** A release body as a card shows it: its images, and the rest as Markdown. */
function releaseNotes(body: string): { images: { url: string; alt: string }[]; rest: string } {
  const { image, rest } = leadingImage(body.trim());
  const { text, images } = htmlToMarkdown(rest);
  return { images: image ? [image, ...images] : images, rest: text };
}

/** The announcement form of a release; /releases replies keep the embed. */
/**
 * A Markdown image at the very start of release notes, such as a blog post's
 * banner. Discord does not render Markdown images, so the card shows it as
 * media instead.
 */
export function leadingImage(body: string): { image: { url: string; alt: string } | null; rest: string } {
  const match = /^!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)\s*/.exec(body);
  if (!match) return { image: null, rest: body };
  return { image: { alt: match[1]!.trim(), url: match[2]! }, rest: body.slice(match[0].length).trim() };
}

export function releaseView(config: MergecordConfig, release: ReleaseSummary): ContainerBuilder {
  const title = releaseTitle(release);

  const container = new ContainerBuilder().setAccentColor(COLORS.release);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## [${truncate(title, 200)}](${release.htmlUrl})`),
  );
  const { images, rest } = releaseNotes(release.body ?? "");
  if (images.length > 0) {
    // A gallery holds ten items at most.
    const items = images.slice(0, 10).map((image) => {
      const item = new MediaGalleryItemBuilder().setURL(image.url);
      if (image.alt) item.setDescription(truncate(image.alt, 1024));
      return item;
    });
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...items));
  }
  if (rest) {
    const body = linkifyReleaseNotes(rest, config.github.organization, release.repository);
    // V2 shares a 4000-character budget across the whole message.
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(truncate(body, 3200)));
  }

  const footer = [
    release.author ? `by [${release.author.login}](https://github.com/${release.author.login})` : null,
    release.publishedAt ? relativeTimestamp(release.publishedAt) : null,
    release.prerelease ? "prerelease" : null,
    config.project.name,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer}`));

  return container;
}


/**
 * How a contributor is written in a feed card: their Discord mention when
 * they have linked, otherwise a link to the GitHub profile the event came
 * from — never dead text for a real person.
 */
function contributorReference(contributor: { login: string; mention: string | null }): string {
  return contributor.mention ?? `[@${contributor.login}](https://github.com/${contributor.login})`;
}


/**
 * A third-party release, as feed news. Clearly attributed and compact: it is
 * someone else's release, so their notes are summarized rather than
 * republished in full.
 */
export function externalReleaseView(config: MergecordConfig, release: ReleaseSummary): ContainerBuilder {
  const lines = [`## 🧩 [${truncate(releaseTitle(release), 200)}](${release.htmlUrl})`];
  if (release.body?.trim()) {
    const { text } = htmlToMarkdown(release.body.trim());
    const body = linkifyReleaseNotes(text, config.github.organization, release.repository);
    lines.push(truncate(body, 600));
  }

  const footer = [
    release.author ? `by [${release.author.login}](https://github.com/${release.author.login})` : null,
    "third-party release",
    config.project.name,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  return announcementView(COLORS.info, lines.join("\n"), footer, release.author?.avatarUrl);
}


/**
 * The close of the loop escalation opened: the issue a conversation became
 * has been resolved, and the answer lands back where the question was asked.
 */
export function escalationClosedView(
  config: MergecordConfig,
  issue: { repository: string; number: number; title: string; htmlUrl: string; stateReason: string | null },
): ContainerBuilder {
  const outcome = issue.stateReason === "not_planned" ? "closed as not planned" : "resolved";
  return announcementView(
    COLORS.contributor,
    `## ✅ Raised here, ${outcome}\n` +
      `**[\`${issue.repository}\` #${issue.number} — ${truncate(issue.title, 160)}](${issue.htmlUrl})** ` +
      "started as a conversation in this channel.",
    config.project.name,
  );
}

/** A newly labeled good first issue, framed as an invitation rather than news. */
export function goodFirstIssueView(
  config: MergecordConfig,
  issue: { repository: string; number: number; title: string; htmlUrl: string },
): ContainerBuilder {
  return announcementView(
    COLORS.info,
    `## 🌱 A good place to start\n` +
      `**[\`${issue.repository}\` #${issue.number} — ${truncate(issue.title, 160)}](${issue.htmlUrl})** ` +
      "was just marked as a good first issue.\n" +
      "New here? \`/contribute\` gets you set up.",
    config.project.name,
  );
}


/** A support question that has waited too long, surfaced to staff only. */
export function supportAlertView(
  config: MergecordConfig,
  question: { url: string; askedBy: string; askedAt: Date },
): ContainerBuilder {
  return announcementView(
    COLORS.sponsor,
    `## ⏳ Waiting for an answer\n` +
      `[A question](${question.url}) from <@${question.askedBy}> has been open since ` +
      `${relativeTimestamp(question.askedAt)}.`,
    config.project.name,
  );
}

/** One post a month: the month's accumulated momentum, made visible. */
export function monthlyRecapView(
  config: MergecordConfig,
  monthLabel: string,
  recap: MonthlyRecap,
): ContainerBuilder {
  const lines = [`## 📖 ${config.project.name} in ${monthLabel}`];

  if (recap.newContributors.length > 0) {
    const names = recap.newContributors
      .map((login) => `[@${login}](https://github.com/${login})`)
      .join(", ");
    lines.push(
      `**${recap.newContributors.length}** first-time contributor${recap.newContributors.length === 1 ? "" : "s"}: ${truncate(names, 800)}`,
    );
  }

  const counts = [
    recap.mergedPullRequests > 0 ? `**${recap.mergedPullRequests}** pull requests merged` : null,
    recap.releases > 0 ? `**${recap.releases}** releases` : null,
    recap.packages > 0 ? `**${recap.packages}** new packages` : null,
    recap.newSponsors > 0 ? `**${recap.newSponsors}** new sponsors` : null,
  ].filter((part): part is string => part !== null);
  if (counts.length > 0) lines.push(counts.join(" · "));

  if (lines.length === 1) lines.push("A quiet month.");

  return announcementView(COLORS.info, lines.join("\n"), config.project.name);
}


/** An answer the room endorsed, nudged toward the FAQ — staff-only. */
export function faqNudgeView(
  config: MergecordConfig,
  answer: { url: string; answeredBy: string },
): ContainerBuilder {
  return announcementView(
    COLORS.contributor,
    `## 💡 FAQ material?\n` +
      `[An answer](${answer.url}) by <@${answer.answeredBy}> just got a ✅ from the room. ` +
      "If it would help the next person too, **Save to FAQ** it.",
    config.project.name,
  );
}

export function firstContributionView(
  config: MergecordConfig,
  contributor: { login: string; mention: string | null },
  pr: { repository: string; number: number; title: string; htmlUrl: string },
): ContainerBuilder {
  const who = contributorReference(contributor);

  return announcementView(
    COLORS.contributor,
    `## 🎉 New contributor!\n` +
      `${who} just had their first contribution merged into \`${pr.repository}\`.\n\n` +
      `**[#${pr.number} — ${truncate(pr.title, 180)}](${pr.htmlUrl})**`,
    config.project.name,
    githubAvatar(contributor.login),
  );
}

export function milestoneView(
  config: MergecordConfig,
  contributor: { login: string; mention: string | null },
  milestone: number,
): ContainerBuilder {
  const who = contributorReference(contributor);

  return announcementView(
    COLORS.contributor,
    `## 🎈 Contribution milestone\n` +
      `${who} has now had **${milestone}** contributions merged into ${config.project.name}.`,
    config.project.name,
    githubAvatar(contributor.login),
  );
}

export function newSponsorView(
  config: MergecordConfig,
  sponsor: { login: string | null; mention: string | null },
): ContainerBuilder {
  // A private sponsor is acknowledged without being identified, and no amount
  // is shown for anyone.
  const who = sponsor.mention ?? (sponsor.login ? `[@${sponsor.login}](https://github.com/${sponsor.login})` : null);

  return announcementView(
    COLORS.sponsor,
    `## 💜 New sponsor\n` +
      (who
        ? `${who} is now supporting ${config.project.name}. Thank you!`
        : `Someone new is supporting ${config.project.name}. Thank you!`),
    config.project.name,
    sponsor.login ? githubAvatar(sponsor.login) : undefined,
  );
}

export function significantPullRequestView(
  config: MergecordConfig,
  contributor: { login: string; mention: string | null },
  pr: { repository: string; number: number; title: string; htmlUrl: string; labels: string[] },
): ContainerBuilder {
  const who = contributorReference(contributor);
  const footer = [
    pr.labels.length > 0 ? truncate(pr.labels.join(", "), 200) : null,
    config.project.name,
  ].filter((part): part is string => Boolean(part));

  return announcementView(
    COLORS.release,
    `## 🔧 Merged\n**[\`${pr.repository}\` #${pr.number} — ${truncate(pr.title, 160)}](${pr.htmlUrl})**\nby ${who}`,
    footer.join(" · "),
    githubAvatar(contributor.login),
  );
}

export interface ContributorView {
  displayName: string;
  /** Null when the person has been recognized without linking GitHub. */
  githubLogin: string | null;
  avatarUrl?: string | null;
  profile: ContributorProfile | null;
  roleNames: string[];
  isSupporter: boolean;
  /** Next contribution milestone, shown as encouragement rather than ranking. */
  nextMilestone?: number | null;
  /** Why a maintainer recognized this person, for work GitHub cannot count. */
  recognitions?: string[];
}

export function contributorEmbed(config: MergecordConfig, options: ContributorView): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.contributor)
    .setTitle(options.displayName)
    .setFooter({ text: config.project.name });

  if (options.githubLogin) embed.setURL(`https://github.com/${options.githubLogin}`);
  if (options.avatarUrl) embed.setThumbnail(options.avatarUrl);

  const fields: APIEmbedField[] = [];

  if (options.githubLogin) {
    fields.push({
      name: "GitHub",
      value: `[@${options.githubLogin}](https://github.com/${options.githubLogin})`,
      inline: true,
    });
  }

  if (options.profile?.contributorSince) {
    fields.push({
      name: "Contributor since",
      value: formatMonth(options.profile.contributorSince),
      inline: true,
    });
  }

  if (options.profile && options.profile.repositories.length > 0) {
    const lines = options.profile.repositories.map(
      (repo) => `\`${repo.repository}\` — ${repo.mergedPrCount} merged PR${repo.mergedPrCount === 1 ? "" : "s"}`,
    );
    fields.push({
      name: `Repositories (${options.profile.totalContributions} total)`,
      value: truncate(lines.join("\n"), FIELD_VALUE_LIMIT),
    });
  }

  // Encouragement needs something to build on: "1 more to reach 1" for
  // someone yet to contribute is a countdown to the starting line.
  if (options.profile && options.nextMilestone && options.profile.totalContributions > 0) {
    const remaining = options.nextMilestone - options.profile.totalContributions;
    fields.push({
      name: "Next milestone",
      value: `${remaining} more to reach ${options.nextMilestone}`,
      inline: true,
    });
  }

  // Third-party work is shown as where somebody has worked, kept visibly
  // apart from what they have contributed to this project.
  if (options.profile && options.profile.externalRepositories.length > 0) {
    const lines = options.profile.externalRepositories.map(
      (repo) =>
        `[\`${repo.repository}\`](https://github.com/${repo.repository}) — ` +
        `${repo.mergedPrCount} merged PR${repo.mergedPrCount === 1 ? "" : "s"}`,
    );
    fields.push({
      name: "Also works on",
      value: truncate(lines.join("\n"), FIELD_VALUE_LIMIT),
    });
  }

  if (options.roleNames.length > 0) {
    fields.push({ name: "Roles", value: truncate(options.roleNames.join("\n"), FIELD_VALUE_LIMIT) });
  }

  // Work a maintainer recognized by hand: documentation, triage, design,
  // testing, community support. None of it shows up in a pull request count.
  if (options.recognitions && options.recognitions.length > 0) {
    fields.push({
      name: "Recognized for",
      value: truncate(options.recognitions.map((reason) => `• ${reason}`).join("\n"), FIELD_VALUE_LIMIT),
    });
  }

  // Sponsorship is acknowledged, never quantified. Amounts drive role
  // thresholds and stay out of anything rendered publicly.
  if (options.isSupporter) {
    fields.push({ name: "Support", value: `Supports ${config.project.name} 💜` });
  }

  if (!options.profile && !options.isSupporter && fields.length === 0) {
    embed.setDescription("No merged contributions recorded yet — that just means there is room to start.");
  }

  return embed.addFields(fields);
}

export function onboardingEmbed(
  config: MergecordConfig,
  options: {
    stage: { kind: "unlinked" } | { kind: "newcomer" } | { kind: "contributor"; total: number };
    suggestions: { label: string; issues: IssueSummary[] } | null;
    contributingUrl: string | null;
    hasDocs: boolean;
  },
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.contributor)
    .setTitle(`Contributing to ${config.project.name}`)
    .setFooter({ text: config.project.name });

  // What is worth saying depends on where the person already is.
  const opening =
    options.stage.kind === "unlinked"
      ? "Start by linking your GitHub account with `/link github`. That is what lets contributions and " +
        "sponsorship show up here — it only asks for `read:user`, and never stores a token."
      : options.stage.kind === "newcomer"
        ? "Your GitHub account is linked, so anything you land will be recognized automatically."
        : `You have **${options.stage.total}** merged ${
            options.stage.total === 1 ? "contribution" : "contributions"
          }. Thank you — here is what could use attention next.`;

  embed.setDescription(opening);

  if (options.suggestions) {
    const lines = options.suggestions.issues.map(
      (issue) => `\`${issue.repository}\` [#${issue.number} — ${truncate(issue.title, 80)}](${issue.htmlUrl})`,
    );
    embed.addFields({
      name: `Open \`${options.suggestions.label}\``,
      value: truncate(lines.join("\n"), FIELD_VALUE_LIMIT),
    });
  } else {
    embed.addFields({
      name: "Open issues",
      value:
        "Nothing is tagged for newcomers right now. `/issues` lists everything open, and asking here is " +
        "always a reasonable way to start.",
    });
  }

  const pointers = [
    options.contributingUrl ? `[Contributing guide](${options.contributingUrl})` : null,
    options.hasDocs ? "`/docs` — search the documentation" : null,
    "`/issues` — everything open, filterable by label",
  ].filter((line): line is string => line !== null);

  return embed.addFields({ name: "Where to look", value: pointers.join("\n") });
}

/** The waves line is parsed back out of the message on every click. */
export const WAVE_PREFIX = "-# 👋 ";

const PROFILE_URL = "https://discord.com/users/";

/** Someone who waved: an ID to recognize them by, a name to show. */
export interface Waver {
  id: string;
  /**
   * Null for a waver read back off a card written before waves were links,
   * where the mention is all there is to go on.
   */
  name: string | null;
}

/**
 * A waver, written as a link to their profile rather than as a mention.
 *
 * A mention would make everyone who waves a mentioned user on the message, so
 * their client paints the card with the "you were mentioned" highlight and
 * files it under recent mentions — a ping, for saying hello. A profile link
 * reads the same, notifies nobody, and still carries the ID the next click
 * needs to tell who has already waved.
 */
function waveLink(waver: Waver): string {
  return waver.name === null ? `<@${waver.id}>` : `[${waver.name}](${PROFILE_URL}${waver.id})`;
}

/** Keeps a display name from breaking the link that carries it. */
export function waveLabel(name: string): string {
  const cleaned = name.replace(/[[\]\\]/g, "").replace(/\s+/g, " ").trim();
  return cleaned === "" ? "Someone" : truncate(cleaned, 80);
}

/**
 * The welcome card: greeting, a wave button, and — once anyone has used it —
 * a line naming everyone who waved, edited in place so a popular arrival
 * never turns into a pile of messages.
 */
export function welcomeView(config: MergecordConfig, mention: string, wavers: Waver[]): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(COLORS.contributor);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `Welcome, ${mention} — this is the ${config.project.name} community.\n\n` +
        "\`/contribute\` finds you a place to start · \`/link github\` gets your work recognized.",
    ),
  );

  if (wavers.length > 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`${WAVE_PREFIX}${wavers.map(waveLink).join(", ")}`),
    );
  }

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("wave").setStyle(ButtonStyle.Secondary).setEmoji("👋").setLabel("Wave to say hi"),
    ),
  );

  return container;
}

/** A waver written either way: as a profile link, or as an older mention. */
const WAVER = /\[([^\]]+)\]\(https:\/\/discord\.com\/users\/(\d+)\)|<@!?(\d+)>/g;

/**
 * Reads the newcomer and the wavers back out of a welcome card's text, so a
 * click needs no storage: the message is the state.
 *
 * Cards posted before waves became links carry plain mentions, and those are
 * still read — a click on an old card must not silently drop whoever already
 * waved on it.
 */
export function parseWelcome(texts: string[]): { mention: string | null; wavers: Waver[] } {
  const greeting = texts.find((text) => text.startsWith("Welcome, "));
  const mention = greeting ? (/<@!?\d+>/.exec(greeting)?.[0] ?? null) : null;

  const waveLine = texts.find((text) => text.startsWith(WAVE_PREFIX));
  const wavers: Waver[] = [];

  for (const match of waveLine?.slice(WAVE_PREFIX.length).matchAll(WAVER) ?? []) {
    const [, name, linked, mentioned] = match;
    if (linked) wavers.push({ id: linked, name: name ?? null });
    else if (mentioned) wavers.push({ id: mentioned, name: null });
  }

  return { mention, wavers };
}

export function newPackageView(
  config: MergecordConfig,
  entry: { name: string; description: string | null; homepage: string | null; repository: string | null; tags: string[] },
): ContainerBuilder {
  const title = entry.homepage
    ? `## 📦 New package: [${truncate(entry.name, 200)}](${entry.homepage})`
    : `## 📦 New package: ${truncate(entry.name, 200)}`;

  const lines = [title];
  if (entry.description) lines.push(truncate(entry.description, 1000));
  const footer = [
    entry.repository ? `Maintained by [${entry.repository}](https://github.com/${entry.repository})` : null,
    entry.tags.length > 0 ? entry.tags.join(", ") : null,
    config.project.name,
  ].filter((part): part is string => Boolean(part));

  const owner = entry.repository?.split("/")[0];
  return announcementView(COLORS.contributor, lines.join("\n"), footer.join(" · "), owner ? githubAvatar(owner) : undefined);
}

export function newStyleRepoView(
  config: MergecordConfig,
  repo: { fullName: string; description: string | null; url: string; stars: number },
  topic: string,
): ContainerBuilder {
  const lines = [`## 🧩 New style repository: [${truncate(repo.fullName, 200)}](${repo.url})`];
  if (repo.description) lines.push(truncate(repo.description, 1000));

  const footer = [
    repo.stars > 0 ? `⭐ ${repo.stars}` : null,
    `${config.project.name} — tagged ${topic}`,
  ].filter((part): part is string => Boolean(part));

  return announcementView(COLORS.info, lines.join("\n"), footer.join(" · "), githubAvatar(repo.fullName.split("/")[0]!));
}

/**
 * A blog post: title, summary, and — when the feed carries one — the post's
 * banner at full width beneath them, the way the link itself would unfurl.
 */
export function blogPostView(
  config: MergecordConfig,
  post: { title: string; url: string; description: string | null; imageUrl?: string | null },
): ContainerBuilder {
  const lines = [`## ✍️ New on the blog: [${truncate(post.title, 200)}](${post.url})`];
  if (post.description) lines.push(truncate(post.description, 1000));

  const container = new ContainerBuilder()
    .setAccentColor(COLORS.info)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")));

  if (post.imageUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(post.imageUrl)),
    );
  }

  return container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${config.project.name} — blog`),
  );
}

export function packagesEmbed(
  config: MergecordConfig,
  entries: { name: string; description: string | null; homepage: string | null; tags: string[] }[],
  filterTag: string | null,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.info)
    .setTitle(filterTag ? `Packages — ${filterTag}` : "Packages")
    .setFooter({ text: config.project.name });

  if (entries.length === 0) {
    return embed.setDescription(
      filterTag ? "No packages carry that tag." : "The package registry is empty.",
    );
  }

  const lines = entries.map((entry) => {
    const name = entry.homepage ? `[**${entry.name}**](${entry.homepage})` : `**${entry.name}**`;
    return entry.description ? `${name} — ${truncate(entry.description, 120)}` : name;
  });

  return embed.setDescription(truncate(lines.join("\n"), DESCRIPTION_LIMIT));
}

export function docsEmbed(
  config: MergecordConfig,
  query: string,
  results: { title: string; url: string | null; excerpt: string | null; ancestors: string[] }[],
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.info)
    .setTitle(`Documentation — ${truncate(query, 200)}`)
    .setFooter({ text: config.project.name });

  if (results.length === 0) {
    return embed.setDescription(
      `Nothing in the documentation matched that. Try fewer or more general words.`,
    );
  }

  const lines: string[] = [];
  for (const result of results.slice(0, 5)) {
    // The breadcrumb is what makes two similarly named pages distinguishable.
    const heading = result.ancestors.length > 0
      ? `${result.ancestors.join(" › ")} › ${result.title}`
      : result.title;

    // Field names cannot carry links, so results live in the description,
    // where the title itself is the link instead of a dangling "Open".
    lines.push(result.url ? `**[${truncate(heading, 200)}](${result.url})**` : `**${truncate(heading, 200)}**`);

    if (result.excerpt) {
      const excerpt = truncate(collapseWhitespace(result.excerpt), 200);
      // A match on a bare keyword produces a one-word excerpt, which tells
      // the reader nothing the title did not; only real sentences help.
      if (excerpt.length >= 20) lines.push(`> ${excerpt}`);
    }
  }

  return embed.setDescription(truncate(lines.join("\n"), DESCRIPTION_LIMIT));
}

/** Search excerpts arrive with newlines and runs of spaces that waste an embed. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function issuesEmbed(
  config: MergecordConfig,
  issues: IssueSummary[],
  filterLabel: string | null,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.info)
    .setTitle(filterLabel ? `Open issues — ${filterLabel}` : "Open issues")
    .setFooter({ text: config.project.name });

  if (issues.length === 0) {
    return embed.setDescription(
      filterLabel
        ? `Nothing open with that label right now.`
        : "No open issues found across the configured repositories.",
    );
  }

  const lines = issues.map(
    (issue) => `\`${issue.repository}\` [#${issue.number} — ${truncate(issue.title, 90)}](${issue.htmlUrl})`,
  );

  return embed.setDescription(truncate(lines.join("\n"), DESCRIPTION_LIMIT));
}

/**
 * Who is supporting the project, across every platform they support it on.
 *
 * The listing used to be GitHub logins alone, which quietly dropped every
 * Open Collective backer who had not published a GitHub profile — they were
 * counted in the total but never named, so the embed showed a count that did
 * not match the names beneath it. Everyone nameable is named here, and
 * whoever cannot be named is accounted for as a number.
 */

/** The two ways to give, named equally: neither platform is the preferred one. */
function supportLinks(config: MergecordConfig): string {
  const links = [
    `[GitHub Sponsors](https://github.com/sponsors/${config.github.sponsorsAccount})`,
    config.openCollective ? `[Open Collective](https://opencollective.com/${config.openCollective.slug})` : null,
  ].filter((link): link is string => link !== null);

  return `Support ${config.project.name}: ${links.join(" · ")}`;
}

export function sponsorsEmbed(
  config: MergecordConfig,
  summary: SponsorSummary,
  spotlight: SpotlightEntry[] = [],
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.sponsor)
    .setTitle(`Supporting ${config.project.name}`)
    .setFooter({ text: config.project.name });

  // The project's own sponsorship page is the fuller answer; the embed is a
  // summary of it, so it links there rather than trying to replace it.
  if (config.sponsors.pageUrl) embed.setURL(config.sponsors.pageUrl);

  if (summary.total === 0 && spotlight.length === 0) {
    return embed.setDescription(
      `${config.project.name} has no recurring sponsors yet.\n\n${supportLinks(config)}`,
    );
  }

  embed.setDescription(`${sponsorsDescription(config, summary)}\n\n${supportLinks(config)}`);

  if (spotlight.length > 0) {
    embed.addFields({
      name: spotlight.length === 1 ? "Sponsor spotlight" : "Sponsor spotlights",
      value: truncate(
        spotlight.map((entry) => spotlightLine(config, entry)).join("\n"),
        FIELD_VALUE_LIMIT,
      ),
    });
  }

  const spotlighted = new Set(spotlight.map((entry) => entry.sponsor));
  const listed = summary.named.filter((sponsor) => !spotlighted.has(sponsor));

  if (listed.length > 0) {
    embed.addFields({
      name: spotlight.length > 0 ? "Also supporting" : "Sponsors",
      value: nameList(listed.map((sponsor) => sponsorLink(sponsor)), FIELD_VALUE_LIMIT),
    });
  }

  return embed;
}

/**
 * As many names as the field holds, then a count of the rest.
 *
 * Truncating the joined string instead would cut through a markdown link and
 * render the tail of the list as raw brackets — and a list that simply ends
 * reads as the whole list, so the remainder is stated rather than dropped.
 */
function nameList(names: string[], limit: number): string {
  let text = "";

  for (let index = 0; index < names.length; index += 1) {
    const name = names[index]!;
    const candidate = text === "" ? name : `${text}, ${name}`;
    const beyond = names.length - index - 1;
    const tail = beyond > 0 ? `, and ${beyond} more`.length : 0;

    if (candidate.length + tail > limit) {
      // Room was reserved for this sentence on the previous pass.
      return text === "" ? truncate(name, limit) : `${text}, and ${names.length - index} more`;
    }

    text = candidate;
  }

  return text;
}

function sponsorsDescription(config: MergecordConfig, summary: SponsorSummary): string {
  const lines = [
    `**${summary.total}** ${summary.total === 1 ? "person or organization is" : "people and organizations are"} ` +
      `currently supporting ${config.project.name}.`,
  ];

  // Naming both platforms is the point: a backer choosing Open Collective is
  // supporting the project exactly as much as one choosing GitHub Sponsors,
  // and a project that only ever shows one of them says otherwise.
  const platforms = [
    summary.byProvider.githubSponsors > 0
      ? `${summary.byProvider.githubSponsors} through GitHub Sponsors`
      : null,
    summary.byProvider.openCollective > 0
      ? `${summary.byProvider.openCollective} through Open Collective`
      : null,
  ].filter((part): part is string => part !== null);

  if (platforms.length > 1) lines.push(platforms.join(" · "));

  if (summary.unnamed > 0) {
    lines.push(
      summary.unnamed === 1
        ? "One gives privately and is not named here."
        : `${summary.unnamed} give privately and are not named here.`,
    );
  }

  return truncate(lines.join("\n"), DESCRIPTION_LIMIT);
}

function spotlightLine(config: MergecordConfig, entry: SpotlightEntry): string {
  const amount = sponsorAmount(config, entry.sponsor);
  const suffix = [entry.note, amount ? `${amount} a month` : null]
    .filter((part): part is string => part !== null)
    .join(" · ");

  return suffix ? `${sponsorLink(entry.sponsor, true)} — ${suffix}` : sponsorLink(entry.sponsor, true);
}

function sponsorLink(sponsor: PublicSponsor, bold = false): string {
  const label = sponsorLabel(sponsor);
  const name = bold ? `**${label}**` : label;
  return sponsor.url ? `[${name}](${sponsor.url})` : name;
}

/**
 * Amounts are private unless a project says otherwise, so this is normally
 * nothing at all. Rounded to whole units: nobody needs the cents.
 *
 * Rendered as dollars because GitHub Sponsors reports in USD and Open
 * Collective's own currency is per-collective; a collective raising in another
 * currency should leave `public_sponsor_amounts` off until the currency is
 * carried through the sync.
 */
function sponsorAmount(config: MergecordConfig, sponsor: PublicSponsor): string | null {
  if (!config.privacy.publicSponsorAmounts) return null;
  if (sponsor.monthlyAmountCents <= 0) return null;
  return `$${Math.round(sponsor.monthlyAmountCents / 100).toLocaleString("en-US")}`;
}

export interface ProjectStatus {
  latestReleases: { repository: string; tagName: string; htmlUrl: string; publishedAt: Date | null }[];
  openIssues: number;
  openPullRequests: number;
  stars: number;
  /** Of issues opened in the recent window, how many are already closed. */
  recentIssues: { opened: number; closed: number };
  contributors: number;
  sponsors: number;
  /** Followers of the sponsors account on GitHub. */
  followers: number;
  /** Combined recurring monthly support, or null while the project keeps it private. */
  fundingMonthlyCents: number | null;
  /** Curated registry entries. */
  packages: number;
  /** Repositories carrying the discovery topic. */
  styleRepos: number;
  /** When the figures were gathered. Rendered as a self-updating timestamp. */
  updatedAt: Date;
}

/**
 * The project status as a Components V2 container.
 *
 * The dashboard was an embed for most of its life; the container layout
 * earns its keep with separators between the groups and link buttons beside
 * them, neither of which an embed can hold.
 */
export function projectStatusView(config: MergecordConfig, options: ProjectStatus): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(COLORS.info);

  const title = config.project.url
    ? `## [${config.project.name} — project status](${config.project.url})`
    : `## ${config.project.name} — project status`;
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`${title}\nLast updated ${relativeTimestamp(options.updatedAt)}`),
  );

  if (options.latestReleases.length > 0) {
    const lines = options.latestReleases.map((release) => {
      const link = `\`${release.repository}\` [${release.tagName}](${release.htmlUrl})`;
      return release.publishedAt ? `${link} — ${relativeTimestamp(release.publishedAt)}` : link;
    });
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(truncate(`### Latest releases\n${lines.join("\n")}`, FIELD_VALUE_LIMIT)),
    );
  }

  const development = [
    "### Development",
    `Open issues: **${options.openIssues}**`,
    `Open PRs: **${options.openPullRequests}**`,
    `Stars: **${options.stars}**`,
  ];
  // A rate needs a sample; two issues resolved out of two says nothing.
  if (options.recentIssues.opened >= 5) {
    const rate = Math.round((options.recentIssues.closed / options.recentIssues.opened) * 100);
    development.push(`Recent issues resolved: **${rate}%**`);
  }

  container.addSeparatorComponents(new SeparatorBuilder());
  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(development.join("\n")))
      .setButtonAccessory(linkButton("Issues", `https://github.com/${config.github.organization}/${config.github.repositories[0]}/issues`)),
  );

  const community = [
    "### Community",
    `Contributors: **${options.contributors}**`,
    `Sponsors: **${options.sponsors}**`,
    `Followers: **${options.followers}**`,
  ];
  if (options.fundingMonthlyCents !== null) {
    community.push(`Funding: **$${Math.round(options.fundingMonthlyCents / 100)}/mo**`);
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(community.join("\n")))
      .setButtonAccessory(
        linkButton("Sponsor", `https://github.com/sponsors/${config.github.sponsorsAccount}`),
      ),
  );

  if (options.packages > 0 || options.styleRepos > 0) {
    const ecosystem = ["### Ecosystem"];
    if (options.packages > 0) ecosystem.push(`Packages: **${options.packages}**`);
    if (options.styleRepos > 0) ecosystem.push(`Style repos: **${options.styleRepos}**`);
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(ecosystem.join("\n")));
  }

  // Following costs nothing and sustains a project; one quiet row of buttons
  // is the whole campaign.
  const follows = [linkButton("Follow on GitHub", `https://github.com/${config.github.sponsorsAccount}`)];
  if (config.project.twitter) {
    follows.push(linkButton("Follow on X", `https://x.com/${config.project.twitter}`));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(...follows),
  );

  return container;
}

function linkButton(label: string, url: string): ButtonBuilder {
  return new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
}

/** Discord renders `<t:seconds:R>` as a live relative time, in local format. */
export function relativeTimestamp(date: Date): string {
  return `<t:${Math.floor(date.getTime() / 1000)}:R>`;
}


function formatMonth(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
