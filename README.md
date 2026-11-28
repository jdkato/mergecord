# Mergecord

**GitHub-native community management for open-source Discord servers.**

Mergecord connects a Discord server to the places an open-source project
actually lives — GitHub, GitHub Sponsors, and Open Collective — so that
contribution and support are recognized in Discord automatically.

It is not a general-purpose moderation or notification bot. It exists to make
Discord a useful interface to the project itself.

## What it does

- **Links Discord accounts to GitHub accounts** through GitHub OAuth, storing
  immutable platform IDs rather than usernames.
- **Grants a `Contributor` role automatically** once someone has a merged pull
  request in any configured repository.
- **Grants sponsor roles** from GitHub Sponsors and Open Collective, treating
  both as the same underlying idea of support.
- **Announces releases** from every configured repository into one channel,
  with a discussion thread per release.
- **Celebrates first contributions and milestones** without turning the project
  into a leaderboard.
- **Answers questions about the project** from Discord: `/contributor`,
  `/project`, `/releases`, `/issues`, `/sponsors`.
- **Maintains a live project dashboard** as a single message edited in place,
  so status is always current without generating notifications.
- **Curates a project feed** of things worth interrupting people for, and
  nothing else.
- **Promotes Discord discussions into GitHub issues**, so a good idea raised in
  chat does not scroll away.
- **Searches the project documentation** from Discord, so questions the docs
  already answer get a link instead of a retype.
- **Recognizes package authors** from the project's own registry, and announces
  newly listed packages.
- **Announces new blog posts** from the project's RSS feed, as a title, a
  summary and a link.
- **Marks who knows which area** through repository-scoped roles, including
  third-party ecosystem repositories.
- **Publishes project events as native Discord scheduled events**, so office
  hours get RSVPs and reminders.
- **Promotes showcase posts into a pull request** adding the project to its own
  adopters list.
- **Onboards new contributors** by answering "where do I start" differently
  depending on who is asking.
- **Folds good Discord answers back into the documentation**, so support work
  ends up somewhere searchable.
- **Reconciles everything periodically**, so a missed webhook repairs itself.

Multi-repository projects are the default assumption. A contributor who opens
pull requests against a core tool, its language server, and its GitHub Action
has one unified profile.

## Commands

| Command | Who can run it | What it does |
| --- | --- | --- |
| `/link github` | anyone | Connect a GitHub account (reply is private) |
| `/unlink github` | anyone | Disconnect it again |
| `/contribute` | anyone | Where to start, based on where you already are |
| `/contributor [user]` | anyone | Contribution profile across all repositories |
| `/project` | anyone | Open issues, open PRs, contributors, sponsors |
| `/releases [repository]` | anyone | Recent releases |
| `/issues [label]` | anyone | Open issues, filterable by label |
| `/sponsors` | anyone | Who is supporting the project |
| `/docs [query]` | anyone | Search the documentation (needs GitBook configured) |
| `/packages [tag]` | anyone | Browse the package registry (needs a registry configured) |
| `/help` | anyone | Command overview |
| `/setup` | Manage Server | List missing channels and roles, and create them |
| `/recognize` | Manage Roles | Grant a role for work GitHub cannot measure |
| `/unrecognize` | Manage Roles | Withdraw a manual grant |

Plus three right-click actions on any message, under **Apps**:
**Create GitHub Issue** ([escalating a discussion](#escalating-a-discussion)),
**Add to Showcase** ([promoting a showcase post](#promoting-a-showcase-post)),
and **Save to FAQ** ([folding an answer into the docs](#folding-an-answer-into-the-docs)).

## Setup

### 1. Install

```bash
npm install
npm run build
```

Requires Node.js 22 or newer.

### 2. Create the Discord application

Create an application and bot at
<https://discord.com/developers/applications>, then invite it with these
scopes and permissions:

- Scopes: `bot`, `applications.commands`
- Permissions: Manage Roles, Send Messages, Embed Links, Create Public Threads,
  Manage Threads, Manage Channels if you want `/setup` to create channels, and
  Manage Events if you enable event syncing

Message content is never read, so that intent is never requested.

**One privileged intent is conditional.** If you set `onboarding.welcome_channel`,
Mergecord requests `GUILD_MEMBERS` so it can see arrivals, and you must enable
**Server Members Intent** in the developer portal under Bot → Privileged Gateway
Intents. Leave the welcome channel unset and no privileged intent is requested
at all — looking a member up by ID is a REST call that needs none.

Run **`/setup`** once the bot is online: it lists every channel and role your
config names and which are missing, and `/setup create:true` creates them.

**Move the bot's role above every role it manages** in Server Settings → Roles.
Discord refuses role changes above the bot's own position. Mergecord reports
any role it cannot manage at startup rather than failing quietly later.

### 3. Configure

```bash
cp config/mergecord.example.yml config/mergecord.yml
cp .env.example .env
```

Edit both. `config/mergecord.yml` is meant to be committed; `.env` is not.

Create the Discord roles named in your config before starting the bot.

### 4. Register slash commands

```bash
npm run register-commands
```

Commands are registered to the configured guild, so they appear immediately.
Re-run this whenever role definitions change, since `/recognize` builds its
choices from your config.

### 5. Run

```bash
npm start
```

For hosting options, a Dockerfile, systemd and Fly.io examples, backup
guidance, and the failure modes worth recognizing, see
**[docs/deploying.md](docs/deploying.md)**.

### 6. Add the GitHub webhook (optional but recommended)

Point a webhook at `https://your-host/webhooks/github` with content type
`application/json` and the secret from `GITHUB_WEBHOOK_SECRET`. Subscribe to
**Releases**, **Pull requests**, and **Sponsorships**.

Without webhooks the bot still works — reconciliation catches everything on its
next sweep — but updates are delayed rather than immediate.

## Configuration

Roles are defined as a map from your own key to how the role is earned:

```yaml
roles:
  contributor:
    name: Contributor
    github:
      merged_pr: true

  sponsor:
    name: Sponsor
    github_sponsors: true
    open_collective: true

  gold_sponsor:
    name: Gold Sponsor
    github_sponsors: true
    open_collective: true
    minimum_monthly: 100

  package_author:
    name: Package Author
    manual: true
```

There are three kinds of criteria:

- **`github.merged_pr`** — earned by contribution. Permanent by default.
- **`github_sponsors` / `open_collective`** — earned by active recurring
  support. Revoked when support lapses. `minimum_monthly` sets a tier
  threshold in whole currency units.
- **`manual: true`** — maintainer-assigned only. Reconciliation never adds or
  removes these on its own.

Roles are independent rather than hierarchical, so someone can be a
`Contributor` and a `Sponsor` at once.

Each role can also carry `color` and `hoist`:

```yaml
  contributor:
    name: Contributor
    color: "#57F287"
    hoist: true
```

`hoist` gives holders their own section in the member list. It matters more
than it sounds: a grey, unhoisted role is recognition nobody can see, which
defeats the point. Leave either field out and Mergecord never changes it, so a
role somebody styled by hand stays as they left it. `/setup create:true`
applies both, to new roles and existing ones alike.

### Knowledge roles

A contribution role can be scoped to particular repositories, which turns it
from recognition into a marker of *where* somebody has worked — useful for
answering "who knows the language server?" in a server of any size.

```yaml
github:
  repositories: [vale, vale-ls, vale-action]
  external_repositories:
    - redhat-documentation/vale-at-red-hat

roles:
  language_server:
    name: Language Server
    github:
      merged_pr: true
      repositories: [vale-ls]

  ecosystem:
    name: Ecosystem
    github:
      merged_pr: true
      repositories: [redhat-documentation/vale-at-red-hat]
```

`external_repositories` tracks work outside the organization — ecosystem
projects, third-party integrations, community styles. **That work never counts
towards project contribution totals or an unscoped `Contributor` role.**
Maintaining a third-party integration tells you someone knows the area; it is
not the same as contributing to the project, and conflating the two would
inflate both the dashboard and people's profiles. `/contributor` shows it under
"Also works on", separate from their contributions.

Where GitHub cannot see it at all, `/recognize` still grants any of these by
hand.

Any string in the config may reference an environment variable as `${VAR}` or
`${VAR:-default}`. References inside YAML comments are left alone.

## Design notes

A few decisions are worth stating explicitly, because they are the kind of
thing that is hard to change later.

**Support is summed across providers, not maxed.** Someone giving $50/month on
GitHub Sponsors and $50/month on Open Collective reaches a $100 tier. Taking
the highest single sponsorship instead would quietly penalize people for
splitting their support across platforms, which contradicts the goal of making
recognition independent of where somebody gave.

**Permanent roles are never removed.** Contribution history does not stop being
true, so once `Contributor` is granted, reconciliation leaves it alone. Sponsor
roles are revocable because they describe a present state rather than a past
one.

**Manual roles are never touched in either direction.** They exist for
documentation, triage, design, testing, and community work — contributions
GitHub cannot count. Automation has no basis on which to judge them, so it does
not try.

**A provider outage never revokes roles.** Each sync replaces one provider's
state wholesale, which is what makes a missed cancellation self-correcting. If
the provider API fails, the replace is skipped entirely rather than applied with
partial data, so an outage cannot look like everybody cancelling at once.

**Webhook deliveries are refused when unverified.** Without
`GITHUB_WEBHOOK_SECRET` set, anyone could forge project events, so the endpoint
returns 503 rather than trusting them.

**The first run seeds silently.** A project adopting Mergecord does not want
several years of release history replayed into its channel, so the first
release poll on a fresh database records what exists without announcing it.

**The feed is opt-in, not opt-out.** Significant merged pull requests are
matched by label, and the label list is empty by default. A feed that posts
every merge is exactly what a curated feed exists to avoid, so a project has to
say which merges matter. At most one feed post is made per pull request, in
descending order of interest: first contribution, then milestone, then
significance.

**Sponsor privacy fails closed.** A sponsorship whose privacy level is anything
other than an explicit `public` — including missing or unrecognized — is
treated as private and welcomed without naming anyone. Guessing wrong in the
other direction would expose someone who asked not to be named.

**Tiers stack.** Someone giving $100/month holds both `Sponsor` and
`Gold Sponsor`, because both criteria are satisfied and roles are evaluated
independently. If you want highest-tier-only, that is a change to
`decideRoles`, not a config option.

## Folding an answer into the docs

Right-click a good answer → **Apps → Save to FAQ**. A modal opens with the
answer prefilled, and submitting it opens a pull request adding a Q&A entry to
the documentation's FAQ.

```yaml
faq:
  repository: vale.sh
  path: docs/guides/faq.md
  allowed_roles:
    - Maintainer
```

This exists because a Discord answer is invisible: not indexed, barely
searchable even inside Discord, and gone from view within a day. Vale's FAQ
already tells people to ask in Discord when it does not cover their case, so
this is that loop closing — the documentation is what search engines actually
read.

Some details worth knowing:

- **Sections come from the live document**, not from config, so they cannot
  drift out of step with the real FAQ. The accepted headings are shown in the
  modal.
- **The question is prefilled from the message being replied to.** Right-click
  the answer and the question usually fills itself in, because that is where it
  was asked.
- **Entries are appended within their section**, not sorted. The FAQ is in a
  curated order, and an insertion should read as an addition rather than a
  rearrangement of somebody's deliberate sequence.
- **A duplicate question is refused**, across every section, not just the one
  being added to.
- Discord formatting is repaired on the way in: an unclosed code fence is
  closed, since one would otherwise swallow the rest of the page, and mentions
  that mean nothing outside the server are replaced.

## Onboarding

`/contribute` answers "where do I start" using what the bot already knows, so
the reply is one useful thing rather than the whole contributing guide:

- **Not linked** — how to link, and what linking does and does not expose.
- **Linked, nothing merged yet** — issues tagged for newcomers.
- **An existing contributor** — their total, and what needs attention now.

```yaml
onboarding:
  contributing_url: https://docs.vale.sh/guides/contributing
  good_first_issue_labels:
    - good first issue
    - help wanted
  # welcome_channel: welcome
```

Labels are tried **in order** and the first with anything open wins, rather
than being merged. A newcomer should not be handed a hard task simply because
it sorted first.

`welcome_channel` is unset by default, which means no greeting at all. A bot
that messages every arrival is a bot people mute, so this is opt-in. When it is
set, greetings are limited to genuinely recent joins — Discord replays member
events on reconnect, and without that check it would welcome people who joined
months ago.

The greeting carries a **wave** button, in the spirit of Discord's own "wave to
say hi": a click adds you to a line on the card itself, and clicking again
takes it back. The card is edited in place, so a popular arrival stays one
message rather than a pile of them, and it is also the only state — the list of
wavers is read back off the card on each click, so nothing is stored.

Wavers are written as links to their profiles rather than as mentions. A
mention would make everyone who waved a mentioned user on that message, so
their client would paint the card with the "you were mentioned" highlight and
file it under recent mentions — a ping, for saying hello. The newcomer is still
greeted by mention, which is the one notification the card is meant to send.

## Promoting a showcase post

Right-click a message → **Apps → Add to Showcase**. A modal opens prefilled
from the post, and submitting it opens a pull request adding an entry to the
site's adopters list.

```yaml
showcase:
  repository: vale.sh
  path: src/lib/data/adopters.json
  categories:
    - Developer tools
    - Open source
  allowed_roles:
    - Maintainer
```

**The site's own validation rules are enforced before the pull request
exists.** A pull request that fails the project's CI is worse than none at
all — it moves work onto a maintainer instead of saving it. So the category
must be one of the configured set, the context must read as a complete
sentence, the URL must be https, and the name and URL must not already be
listed. Failures come back in Discord saying what to change.

Two details that keep the diff clean: the entry is inserted in
case-insensitive name order rather than appended, and the file is written with
the tab indentation it already uses, so the diff is the added entry and nothing
else. The entry deliberately omits `avatar` — the site's sync script fetches it
from the `github` field, so a pull request never has to carry an image.

Needs a `GITHUB_TOKEN` with write access, as escalation does.

## Events

Point Mergecord at a project's event list and each upcoming entry becomes a
native Discord scheduled event — with an RSVP list, a reminder, and a slot in
the server's Events tab.

```yaml
events:
  repository: vale.sh
  path: src/lib/data/events.json
  default_duration_minutes: 60
```

Requires the **Manage Events** permission, which is not in the default invite;
without it the sync logs a warning and does nothing rather than failing.

Event lists are written for humans, so the reading is deliberately strict:

- **Only UTC times are honoured.** Resolving a named zone like `PST` correctly
  needs rules this does not have, and an event announced an hour off is worse
  than one that is skipped. Non-UTC entries are skipped with a warning naming
  the reason.
- **An unreadable entry is reported, not guessed at.** Everything else in the
  file still syncs.
- **Discord requires an end time**, so an entry giving only a start gets
  `default_duration_minutes`. An end at or before the start is read as running
  past midnight.
- Past events are skipped; Discord refuses a start time in the past anyway.

If the project moves an event, the change is carried across to Discord. If
someone deletes the Discord event, the next sync recreates it.

## Sponsors

`/sponsors` answers who is supporting the project, across both funding
platforms at once. GitHub Sponsors and Open Collective are treated as the same
underlying idea of support throughout — including here, where the reply gives
the combined total, the split between the two, and everyone who can be named.

**An Open Collective backer is named even without a GitHub account.** Matching
a backer to a Discord member needs a GitHub profile, so the listing used to be
GitHub logins alone. That quietly dropped every backer who had not published
one: they were counted in the total but never appeared beneath it, so the
reply showed a number that did not match the names under it. Backers are now
listed under their own name, linked to their Open Collective profile, whether
or not a Discord identity can ever be derived from them.

**Somebody giving on both platforms is one sponsor, not two.** Support is
summed across platforms, exactly as it is for tier thresholds, and they are
listed once under whichever name and profile says most about them.

**Whoever cannot be named is still accounted for.** Private GitHub
sponsorships and incognito Open Collective contributions are reported as a
count — "3 give privately and are not named here" — so the total always adds
up rather than leaving a gap for people to wonder about.

### Sponsor spotlights

Most projects have a few sponsors whose support is load-bearing, and a list
sorted by amount says that badly. A spotlight gives them their own line:

```yaml
sponsors:
  page_url: https://vale.sh/sponsor
  spotlight:
    minimum_monthly: 100
    limit: 4
    notes:
      mintlify: Ships Vale as a built-in CI check
```

There are two ways into the spotlight, because projects mean two different
things by it:

- **`minimum_monthly`** — a threshold, in whole currency units of recurring
  monthly support. Leave it out and only the sponsors named in `notes` are
  spotlighted.
- **`notes`** — one line on what a sponsor does with the project, keyed by
  GitHub login or Open Collective slug. A sponsor with a note is spotlighted
  whatever they give, which is also how support that arrived outside either
  platform gets credited.

A note is the more deliberate signal, so annotated sponsors sort first. Keys
are matched case-insensitively against both platforms' handles; a key matching
nobody who currently sponsors is simply not rendered, so check the handle on
the sponsor's own profile rather than guessing it from their name. Spotlighted
sponsors are not repeated in the list below.

`page_url` links the reply to the project's own sponsorship page, which is
always the fuller answer — the embed is a summary of it, not a replacement.

## Package registry

Many projects keep a machine-readable list of community packages, plugins, or
styles. Point Mergecord at it and three things follow: `/packages`, automatic
`Package Author` roles, and a feed post when something new is listed.

```yaml
packages:
  repository: packages
  path: library.json
  exclude_owners:
    - vale-cli

roles:
  package_author:
    name: Package Author
    packages: true
```

The registry is a JSON array of entries, each with at least a `name` and a
`url` pointing at a GitHub release. **The owner of that release is who gets
recognized** — the release URL is used in preference to the homepage, since a
homepage can be a documentation site belonging to someone else entirely.

`exclude_owners` defaults to the project's own organization. Recognizing
maintainers for publishing the project's own packages is not the point, and
without this most of a typical registry would be first-party.

Two honest limitations. Registries often list packages owned by organizations
rather than people, and an organization matches no individual, so coverage is
partial — but it fails safe: nobody gets a role they did not earn. And one
repository can publish several packages, so an owner's count is packages, not
repositories.

Like releases, the first sync on a fresh database seeds silently rather than
announcing a project's entire existing registry.

## Blog

Point Mergecord at the blog's RSS feed and each new post gets a card in the
project feed, or in a channel of its own.

```yaml
blog:
  feed_url: https://vale.sh/blog/rss.xml
  # channel: blog
```

The card is the title, the feed's summary and a link, and nothing more. The
post is the canonical copy, and a card that inlined the body would go stale
the first time the post was edited in place.

Posts are matched by GUID, so an edited title is not a second announcement,
and a burst of posts is announced oldest first. Like releases, the first read
on a fresh database seeds silently rather than replaying the archive. A post
the bot could not send, because the channel does not exist yet, is retried on
the next sweep once it does.

## Documentation search

Point Mergecord at a GitBook space and `/docs` searches it from Discord,
returning ranked pages with matching excerpts and a breadcrumb.

```yaml
gitbook:
  space_id: "${GITBOOK_SPACE_ID}"
  site_url: https://docs.vale.sh
```

Set `GITBOOK_TOKEN` to an API token with read access to the space. Omit the
whole `gitbook` block and the command is not registered at all, rather than
appearing only to say it is unavailable.

**Set `site_url`.** The GitBook search API returns only `urls.app`, which
points into the GitBook application — a reader without edit access hits a wall.
`site_url` is what turns results into links a community member can actually
open; the app URL is used only when nothing better exists. Mergecord warns at
startup if the space is configured without it.

## Escalating a discussion

Right-click any message → **Apps → Create GitHub Issue**. A modal opens
prefilled from the message; the maintainer adjusts the repository, title, and
any extra context, and the issue link is posted back into the channel.

```yaml
escalation:
  default_repository: vale
  allowed_roles:
    - Maintainer
  labels:
    - from-discord
  link_back: true
```

Three things about this are deliberate:

**It needs a token with write access.** Everything else in Mergecord works with
a read-only `GITHUB_TOKEN`. Escalation is the one thing that writes, so it needs
issue write scope. A read-only token fails with a message saying exactly that
rather than a bare 403 — it is the most likely misconfiguration here.

**The original author is quoted, not impersonated.** Their message goes into the
issue as a blockquote, credited to them, with the escalating maintainer credited
separately. Set `link_back: false` if the server's channels are not public.

**One message becomes one issue.** The message ID is recorded, so a second
attempt returns the existing issue link instead of opening a duplicate. The
check runs again on submit, since two maintainers can have the modal open at
once.

Access is gated by `allowed_roles` if set, and otherwise by the Manage Messages
permission.

## Privacy

- Sponsorship amounts are private by default. They are stored because tier
  thresholds have to be evaluated, and `/sponsors` shows who supports the
  project rather than how much. A project that publishes its funding anyway can
  set `privacy.public_sponsor_amounts: true`, which shows monthly amounts
  beside spotlighted sponsors and nowhere else. They render as US dollars, so
  a collective raising in another currency should leave it off.
- A private GitHub sponsorship, or an incognito Open Collective contribution,
  is never named. It still earns roles and still counts towards the total,
  which is reported as a number of sponsors giving privately.
- Email addresses are never requested or stored. Open Collective backers are
  matched through the GitHub profile they have already made public.
- OAuth requests only `read:user`. The resulting token identifies the user once
  and is then discarded — the bot stores a GitHub user ID, never a token.
- Link URLs are delivered as ephemeral replies, since the URL authorizes a link
  to the person who invoked it.

## The monthly recap

Once a month the feed gets one post naming the people who landed their first
pull request, and counting what else the month held. The first run after
enabling it seeds silently, like every other announcer: a project switching
this on mid-month should not get a recap of a month it half-missed.

**Every figure is timed by when it happened, not by when the bot heard about
it.** That distinction is the whole difficulty. A fresh install claims every
existing release and every registry entry in one silent sweep, so counting
those rows by their own timestamps would report a project's entire history as
though it happened in the month the bot arrived — 240 releases in August, from
a project that shipped four.

So each figure comes from wherever it is true:

- **First-time contributors** and **pull requests merged** are asked of
  GitHub, scoped to the month. "First-time" means no merged pull request in
  any project repository before the month began, which the bot's own
  contribution table cannot answer — it holds the earliest pull request the
  bot has *seen*, and a sync reads the most recent hundred per repository, so
  a maintainer of ten years reads as new. Bot accounts are not counted as
  contributors.
- **Releases** are counted by publication date, so a release claimed during
  seeding counts in the month it shipped, if at all.
- **New packages** and **new sponsors** come from the store, which is right
  here: both rows are written the moment the thing becomes true. Registry
  entries claimed by the silent first sweep are marked as such and never
  counted as new.

## The dashboard

Point `discord.channels.status` at a channel and Mergecord keeps one message
there up to date — latest release per repository, open issues and pull
requests, help-wanted count, contributor and sponsor totals.

The message is edited rather than reposted, so the channel stays quiet. The
"last updated" line is a Discord relative timestamp, which keeps counting up in
each viewer's own client, so the dashboard never looks stale between rewrites.

If the message is deleted, or the status channel is pointed somewhere else, the
bot notices and posts a replacement rather than silently stopping.

## Data storage

SQLite by default, which is enough for the volumes involved. Everything goes
through a `Store` interface, so a PostgreSQL implementation can be added for
larger deployments without touching the rest of the bot.

Platform IDs are stored rather than usernames wherever possible, because
usernames change and IDs do not. Logins are cached alongside them for display.

## Development

```bash
npm run dev         # watch mode
npm test            # node:test
npm run typecheck   # tsc --noEmit
npm run build       # compile to dist/
```

The test suite covers the logic worth protecting — config validation, role
decisions, sponsorship aggregation, webhook verification and parsing, store
semantics, and the HTTP surface — without needing a Discord connection or
network access.

## Project layout

```
src/
├── blog/            Blog feed reading and announcements
├── config/          YAML loading, validation, and normalization
├── contributors/    Contribution tracking and profiles
├── dashboard/       Persistent project status message
├── discord/         Client, role decisions, embeds, commands
├── events/          Project events as Discord scheduled events
├── faq/             Documentation FAQ editing
├── gitbook/         Documentation search
├── github/          REST and GraphQL clients, webhooks, event handling
├── http/            OAuth callback and webhook endpoint
├── identity/        GitHub OAuth account linking
├── jobs/            Reconciliation and scheduling
├── onboarding/      Where a person is, and what to tell them
├── opencollective/  Open Collective member data
├── packages/        Package registry and author recognition
├── releases/        Release announcements
├── showcase/        Adopter entries and validation
├── sponsors/        Provider-neutral sponsorship
├── store/           Store interface and SQLite implementation
└── util/            Logging and duration parsing
```

## Status

**MVP** — account linking, multi-repository configuration, automatic
contributor roles, sponsor roles from both providers, release notifications,
contributor profiles, and periodic reconciliation.

**Phase 2** — first-contribution announcements, contribution milestones, the
persistent project dashboard, issue discovery, release discussion threads,
manual recognition for non-code contributions, the curated project feed, and
richer contributor profiles.

**Phase 3 (in progress)** — Discord-to-GitHub issue escalation, GitBook
documentation search, package registry and author recognition, project events
as Discord scheduled events, showcase promotion, contributor onboarding,
FAQ promotion.

**Not yet built** — additional funding providers (Polar.sh is the obvious next
one) and additional source-control platforms.

**Deliberately not built** — GitHub Discussions integration. Vale's reference
deployment turned Discussions off and uses Discord for that conversation
instead, which is the arrangement this bot is built around: GitHub stays the
source of truth for development, and Discord is where the discussion happens.
Escalation is the path from one to the other.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md)
for setup, and [SECURITY.md](SECURITY.md) to report a vulnerability privately.

## License

[MIT](LICENSE)
