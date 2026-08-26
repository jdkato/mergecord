import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  type APIEmbedField,
} from "discord.js";

import type { ForgecordConfig } from "../config/schema.js";
import type { ContributorProfile } from "../contributors/service.js";
import type { IssueSummary, ReleaseSummary } from "../github/client.js";
import type { SupporterStatus } from "../sponsors/service.js";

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

export function releaseEmbed(config: ForgecordConfig, release: ReleaseSummary): EmbedBuilder {
  const title = release.name?.trim()
    ? `${release.repository} ${release.tagName} — ${release.name.trim()}`
    : `${release.repository} ${release.tagName}`;

  const embed = new EmbedBuilder()
    .setColor(COLORS.release)
    .setTitle(truncate(title, 256))
    .setURL(release.htmlUrl)
    .setFooter({ text: release.prerelease ? `${config.project.name} · prerelease` : config.project.name });

  if (release.body?.trim()) {
    embed.setDescription(truncate(release.body.trim(), DESCRIPTION_LIMIT));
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

export function firstContributionEmbed(
  config: ForgecordConfig,
  contributor: { login: string; mention: string | null },
  pr: { repository: string; number: number; title: string; htmlUrl: string },
): EmbedBuilder {
  const who = contributor.mention ?? `\`@${contributor.login}\``;

  return new EmbedBuilder()
    .setColor(COLORS.contributor)
    .setTitle("🎉 New contributor!")
    .setDescription(
      `${who} just had their first contribution merged into \`${pr.repository}\`.\n\n` +
        `**[#${pr.number} — ${truncate(pr.title, 180)}](${pr.htmlUrl})**`,
    )
    .setFooter({ text: config.project.name })
    .setTimestamp(new Date());
}

export function milestoneEmbed(
  config: ForgecordConfig,
  contributor: { login: string; mention: string | null },
  milestone: number,
): EmbedBuilder {
  const who = contributor.mention ?? `\`@${contributor.login}\``;

  return new EmbedBuilder()
    .setColor(COLORS.contributor)
    .setTitle("🎈 Contribution milestone")
    .setDescription(`${who} has now had **${milestone}** contributions merged into ${config.project.name}.`)
    .setFooter({ text: config.project.name })
    .setTimestamp(new Date());
}

export function newSponsorEmbed(
  config: ForgecordConfig,
  sponsor: { login: string | null; mention: string | null },
): EmbedBuilder {
  // A private sponsor is acknowledged without being identified, and no amount
  // is shown for anyone.
  const who = sponsor.mention ?? (sponsor.login ? `[@${sponsor.login}](https://github.com/${sponsor.login})` : null);

  return new EmbedBuilder()
    .setColor(COLORS.sponsor)
    .setTitle("💜 New sponsor")
    .setDescription(
      who
        ? `${who} is now supporting ${config.project.name}. Thank you!`
        : `Someone new is supporting ${config.project.name}. Thank you!`,
    )
    .setFooter({ text: config.project.name })
    .setTimestamp(new Date());
}

export function significantPullRequestEmbed(
  config: ForgecordConfig,
  contributor: { login: string; mention: string | null },
  pr: { repository: string; number: number; title: string; htmlUrl: string; labels: string[] },
): EmbedBuilder {
  const who = contributor.mention ?? `\`@${contributor.login}\``;

  const embed = new EmbedBuilder()
    .setColor(COLORS.release)
    .setTitle("🔧 Merged")
    .setDescription(
      `**[\`${pr.repository}\` #${pr.number} — ${truncate(pr.title, 160)}](${pr.htmlUrl})**\n\nby ${who}`,
    )
    .setFooter({ text: config.project.name })
    .setTimestamp(new Date());

  if (pr.labels.length > 0) {
    embed.addFields({ name: "Labels", value: truncate(pr.labels.join(", "), FIELD_VALUE_LIMIT) });
  }

  return embed;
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

export function contributorEmbed(config: ForgecordConfig, options: ContributorView): EmbedBuilder {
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
  config: ForgecordConfig,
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

export function welcomeEmbed(config: ForgecordConfig, mention: string): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.contributor)
    .setDescription(
      `Welcome, ${mention}! This server is where ${config.project.name} gets built and talked about.\n\n` +
        "Run `/contribute` whenever you want a place to start, or `/link github` to have your " +
        "contributions recognized here.",
    )
    .setFooter({ text: config.project.name });
}

export function newPackageEmbed(
  config: ForgecordConfig,
  entry: { name: string; description: string | null; homepage: string | null; repository: string | null; tags: string[] },
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.contributor)
    .setTitle(`📦 New package: ${truncate(entry.name, 200)}`)
    .setFooter({ text: config.project.name })
    .setTimestamp(new Date());

  if (entry.homepage) embed.setURL(entry.homepage);
  if (entry.description) embed.setDescription(truncate(entry.description, 1000));

  if (entry.repository) {
    embed.addFields({
      name: "Maintained by",
      value: `[${entry.repository}](https://github.com/${entry.repository})`,
      inline: true,
    });
  }

  if (entry.tags.length > 0) {
    embed.addFields({ name: "Tags", value: entry.tags.join(", "), inline: true });
  }

  return embed;
}

export function newStyleRepoEmbed(
  config: ForgecordConfig,
  repo: { fullName: string; description: string | null; url: string; stars: number },
  topic: string,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.info)
    .setTitle(`🧩 New style repository: ${truncate(repo.fullName, 200)}`)
    .setURL(repo.url)
    .setFooter({ text: `${config.project.name} — tagged ${topic}` })
    .setTimestamp(new Date());

  if (repo.description) embed.setDescription(truncate(repo.description, 1000));
  if (repo.stars > 0) embed.addFields({ name: "Stars", value: String(repo.stars), inline: true });

  return embed;
}

export function packagesEmbed(
  config: ForgecordConfig,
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
  config: ForgecordConfig,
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
  config: ForgecordConfig,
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

export function sponsorsEmbed(
  config: ForgecordConfig,
  options: { total: number; supporters: SupporterStatus[] },
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.sponsor)
    .setTitle(`Supporting ${config.project.name}`)
    .setFooter({ text: config.project.name });

  if (options.total === 0) {
    return embed.setDescription(`${config.project.name} has no recurring sponsors yet.`);
  }

  const description = [
    `**${options.total}** ${options.total === 1 ? "person or organization is" : "people and organizations are"} ` +
      `currently supporting ${config.project.name}.`,
  ];

  if (options.supporters.length > 0) {
    const names = options.supporters
      .map((supporter) => `[@${supporter.githubLogin}](https://github.com/${supporter.githubLogin})`)
      .join(", ");
    description.push("", truncate(names, DESCRIPTION_LIMIT - description[0]!.length - 4));
  }

  return embed.setDescription(description.join("\n"));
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
export function projectStatusView(config: ForgecordConfig, options: ProjectStatus): ContainerBuilder {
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
