# Deploying Mergecord

Mergecord is a small, long-lived Node process. Getting it running is mostly a
matter of picking somewhere that can keep a process alive and give it a little
persistent disk.

This guide covers what it needs, where to host it, how to set it up, and the
failure modes worth recognizing.

## Start here: a working bot in about twenty minutes

Follow this straight through. It gets a bot online and answering commands on
your own machine first, before any server is involved — so when something is
wrong you are debugging one thing, not four.

Each stage ends with something you can check. Nothing below needs a decision;
the reference sections after it cover the choices.

### Stage 1 — a bot that answers

**1. Create the Discord application.**

Go to <https://discord.com/developers/applications> → **New Application**. Name
it, then:

- **Bot** tab → **Reset Token** → copy it. This is `DISCORD_TOKEN`.
- **General Information** tab → copy **Application ID**. This is
  `DISCORD_APPLICATION_ID`.

**2. Invite it to your server.**

Still in the portal: **OAuth2** → **URL Generator**.

- Scopes: tick `bot` and `applications.commands`
- Bot permissions: tick **Manage Roles**, **Send Messages**, **Embed Links**,
  **Create Public Threads**, **Manage Threads**, **Manage Channels**, and
  **Manage Events**

> **Manage Channels** is only used by `/setup create:true`, which creates the
> channels your config names. Leave it off if you would rather make them
> yourself; `/setup` still tells you which are missing.
>
> **Manage Events** is only used if you sync project events into Discord
> (Stage 6). Ticking it now saves a re-invite later; if you leave it off and
> enable `events` anyway, the bot warns at startup and `/setup` flags it.

Open the generated URL, pick your server, authorize.

**3. Get your server ID.**

In Discord: **User Settings → Advanced → Developer Mode** on. Then right-click
your server icon → **Copy Server ID**.

**4. Get a GitHub token.**

<https://github.com/settings/tokens> → **Generate new token (classic)** → tick
**`repo`**, **`read:org`**, and **`read:user`**. Copy it. This is `GITHUB_TOKEN`.

> `read:org` and `read:user` are what make GitHub Sponsors work later.
> `repo` covers reading
> your repositories. You can use a narrower fine-grained token instead — see
> [the token table](#2-a-github-token) — but this gets you moving.

**5. Set it up.**

```console
$ git clone https://github.com/jdkato/mergecord
$ cd mergecord
$ npm install
$ npm run build
$ cp config/mergecord.minimal.yml config/mergecord.yml
$ cp .env.example .env
```

**6. Fill in the two files.**

`config/mergecord.yml` has three values marked `CHANGE ME` — your project name,
your GitHub organization, and one repository to start with. Put your server ID
in `guild_id`.

In `.env`, set only these four for now and leave the rest blank:

```sh
DISCORD_TOKEN=...
DISCORD_APPLICATION_ID=...
GITHUB_TOKEN=...
CONFIG_PATH=./config/mergecord.yml
```

**7. Register the commands and start it.**

```console
$ npm run register-commands
$ npm start
```

**Check:** the logs should end with `Connected to Discord`. In your server, type
`/` and you should see `/project`, `/releases`, `/issues`, `/help`. Run
`/project` — it should come back with real issue and pull request counts.

You will also see two warnings on the way past:

```
WARN  Account linking is disabled...
WARN  GITHUB_WEBHOOK_SECRET is not set...
```

**Both are expected here.** They are Stages 4 and 5, and neither stops anything
else working. Warnings at startup always name a feature that is switched off
and why — they are not errors.

If `/project` answers, the hard part is done. Everything else adds to this.

### Stage 2 — roles and channels

**1. Add a role and a channel to `config/mergecord.yml`:**

```yaml
discord:
  guild_id: "..." # already set
  channels:
    releases: releases

roles:
  contributor:
    name: Contributor
    github:
      merged_pr: true
```

**2. Restart** (`Ctrl-C`, then `npm start`), and re-register commands once so
`/setup` appears:

```console
$ npm run register-commands
```

**3. Run `/setup` in Discord.** It lists every channel and role your config
names, and says which are missing:

```
Channels
❌ `releases` — Release announcements, with a discussion thread each

Roles
❌ Contributor — does not exist

Next
Run /setup create:true and I will create what is missing.
```

**4. Run `/setup create:true`.** The bot creates the missing channel and role.
Roles are created with no permissions at the bottom of the list, which also
puts them below the bot's own role so it can actually assign them.

> **Make the role visible.** A grey, unhoisted role is recognition nobody can
> see. Add `color` and `hoist` and `/setup create:true` applies both:
>
> ```yaml
> roles:
>   contributor:
>     name: Contributor
>     color: "#57F287"
>     hoist: true
>     github:
>       merged_pr: true
> ```
>
> `hoist: true` gives holders their own section in the member list — which is
> what actually makes a role noticeable. Leave either out and Mergecord never
> touches it, so nothing you arranged by hand gets overwritten. `/setup` marks
> a role with 🎨 when its styling differs from your config.

> If you would rather create them by hand, do — then **drag Mergecord's role
> above `Contributor`** in Server Settings → Roles. Discord refuses to assign
> any role above the bot's own, and that is the single most common reason roles
> silently never appear. `/setup` flags it with a ⚠️ if it happens.

**Check:** `/setup` comes back with everything ✅ and *Everything this
configuration needs is in place.* Nobody has the role yet — that needs account
linking, which is Stage 4.

### Stage 3 — put it on a server

Account linking and webhooks both need a public HTTPS URL, so the bot has to
live somewhere before those work. Pick a host from
[Hosting options](#hosting-options) — a $4 DigitalOcean Droplet or a Fly.io
machine are both fine — and follow [Running it](#running-it) for the systemd
unit and reverse proxy.

**Check:** `curl https://your-host/healthz` returns `ok`, and the bot is still
answering `/project` in Discord.

### Stage 4 — account linking

This is what connects a Discord member to their GitHub account, and therefore
what makes contributor and sponsor roles possible.

**1. Create an OAuth app** at
<https://github.com/settings/developers> → **New OAuth App**.

- Homepage URL: your project's site
- **Authorization callback URL**: `https://your-host/oauth/github/callback` —
  this must match exactly

**2. Add three values to `.env` on the server:**

```sh
GITHUB_OAUTH_CLIENT_ID=...
GITHUB_OAUTH_CLIENT_SECRET=...
PUBLIC_URL=https://your-host
```

**3. Restart.** The startup warning about linking being disabled should be gone.

**Check:** run `/link github` in Discord. You should get a private reply with an
authorize link. Follow it, and you should come back to a page confirming the
link — and pick up the `Contributor` role if you have merged pull requests.

### Stage 5 — immediate updates

Without this the bot still works; reconciliation catches everything within the
hour. With it, releases and merges show up straight away.

**1.** In your GitHub repository (or organization) → **Settings → Webhooks →
Add webhook**.

- Payload URL: `https://your-host/webhooks/github`
- Content type: `application/json`
- Secret: generate one with `openssl rand -hex 32`
- Events: **Let me select individual events** → tick **Releases**,
  **Pull requests**, **Sponsorships**

**2.** Put the same secret in `.env` as `GITHUB_WEBHOOK_SECRET` and restart.

**Check:** GitHub's **Recent Deliveries** tab should show a `202` for the ping.
A `503` means the secret is not set on the bot; a `401` means the two secrets do
not match.

### Stage 6 — turn on what you want

Everything else is optional and independent. Copy the block you want from
`config/mergecord.example.yml` into your config, restart, and re-run
`npm run register-commands` if it adds a command.

| You want | Add | Needs |
| --- | --- | --- |
| Release announcements | `discord.channels.releases` | — |
| Live status dashboard | `discord.channels.status` | — |
| Sponsor roles | a `sponsor` role + `opencollective` | `read:org` + `read:user` on the token |
| Sponsor spotlights in `/sponsors` | `sponsors` | — |
| Documentation search | `gitbook` | `GITBOOK_TOKEN` |
| Package registry and roles | `packages` | — |
| Events in Discord | `events` | Manage Events permission |
| Onboarding and welcomes | `onboarding` | Server Members Intent, if welcoming |
| Discord → GitHub issues | `escalation` | token with **write** access |
| Showcase and FAQ promotion | `showcase`, `faq` | token with **write** access |

Add them one at a time and restart between each. Then run `/setup` — anything a
new block needs and does not have shows up there, and `/setup create:true`
makes the channels and roles it names.

---

## What it needs

*Reference from here on. The walkthrough above is the path; this is the
material behind the choices it makes for you.*

Four requirements decide which hosts work:

**A process that stays running.** Mergecord holds a WebSocket connection to
Discord's gateway. It is not a request/response service that can wake on
demand, which rules out most serverless platforms.

**A little persistent disk.** State lives in SQLite. If the filesystem resets
between deploys, everyone has to re-link their GitHub account.

**One instance, not several.** Two instances announce every release twice and
both answer every command. Mergecord does not coordinate across processes.
Scale up the machine if you need to; do not scale out.

**Inbound HTTPS, if you want webhooks or account linking.** GitHub delivers
webhooks to `/webhooks/github`, and the GitHub OAuth flow redirects to
`/oauth/github/callback`. Without a public URL, both features stay off and
everything else still works — reconciliation just picks changes up on its next
sweep instead of immediately.

Resource needs are modest: one small process, a SQLite file, and a few hundred
megabytes of memory. The smallest tier of almost anything is enough.

## Hosting options

### A small VPS — cheapest, most control

A small box from Hetzner, DigitalOcean, or similar, running the process under
systemd with Caddy in front for TLS. Persistent disk is just the disk. Nothing
surprises you later.

Best when you already run a server, or you want the lowest bill.

On DigitalOcean, the **$4/month Basic Droplet** (512 MiB, 10 GiB SSD) is
enough, provided you deploy a built image rather than compiling on the box —
see [Build somewhere else](#build-somewhere-else). Mergecord needs a couple of
hundred megabytes at rest. Take the $6 tier if you want headroom, not because
you need it.

### Fly.io — good fit, minimal operations

Long-running processes, persistent volumes, TLS included. The one thing to get
right is stopping it from scaling to zero — a sleeping machine drops the
gateway connection.

```toml
# fly.toml
app = "mergecord"
primary_region = "iad"

[build]

[env]
  PORT = "3000"
  DATABASE_PATH = "/data/mergecord.db"
  CONFIG_PATH = "/app/config/mergecord.yml"

[mounts]
  source = "mergecord_data"
  destination = "/data"

[http_service]
  internal_port = 3000
  force_https = true
  # Both of these matter. Fly stops idle machines by default, and an idle
  # machine here is one that has simply not received a webhook lately.
  auto_stop_machines = false
  min_machines_running = 1
```

```console
$ fly launch --no-deploy
$ fly volumes create mergecord_data --size 1
$ fly secrets set DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... GITHUB_TOKEN=...
$ fly deploy
```

### Railway or Render — easiest, priciest

Both run a container with a persistent volume and hand you a URL. Deploy from
the repository, add a volume, set the environment variables. On Render, use a
**Background Worker** only if you do not need webhooks; otherwise use a **Web
Service** so the HTTP endpoints are reachable.

### Docker anywhere else

The repository ships a `Dockerfile`. The image bakes in `config/`, since
configuration is version-controlled and holds no secrets, and expects the
database on a volume at `/data`.

```console
$ docker build -t mergecord .
$ docker run -d --name mergecord \
    --restart unless-stopped \
    -p 3000:3000 \
    -v mergecord-data:/data \
    --env-file .env \
    mergecord
```

Override the baked-in config without rebuilding by bind-mounting over it:
`-v $(pwd)/config:/app/config:ro`.

### Free Discord bot panels

A category worth understanding rather than dismissing. Hosts like
[Wispbyte](https://wispbyte.com/free-discord-bot-hosting) and
[Pella](https://www.pella.app/) offer free always-on containers aimed
specifically at Discord bots, usually a Pterodactyl-style panel: upload files,
pick a Node version, press start.

For a *typical* Discord bot — no state, no inbound HTTP — they are a reasonable
fit. Mergecord asks for two things more than that bot does, and both are where
these hosts get thin.

**Check the renewal terms before anything else.** Pella's free tier requires
manual renewal roughly every 24 hours and grants about 16 hours per renewal.
For something that is supposed to hold a gateway connection continuously, that
is disqualifying: it will be down, and it will be down at times nobody chose.
Their paid tier (a couple of dollars a month) does not have this problem, at
which point a VPS is competitive.

**Check whether you get HTTPS, not just a port.** Panel hosts allocate a raw
TCP port on a shared node — `node.example.com:25565` rather than a hostname
with a certificate. GitHub will deliver webhooks over plain HTTP, but the OAuth
callback carries an authorization code, and sending that unencrypted is not
something to accept for convenience. If the host gives you a port and no TLS,
put a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
in front: it gives you an HTTPS hostname pointing at the container without
needing an inbound port at all, and it is free.

Wispbyte looks workable on both counts — Pterodactyl containers have a
persistent filesystem, and ports are allocated rather than absent — though its
knowledge base blocked automated fetches, so treat the specifics as unverified
and check the current terms yourself.

**The wider caution is about what you would be storing there.** Mergecord holds
the Discord ↔ GitHub identity mapping for your whole community, and that is the
one thing no reconciliation can rebuild. A shared free panel with no backup
story, no volume snapshots, and terms that can change is a poor place to keep
it. For a project that has sponsors and a contributor base, a €4 VPS you
control is worth the €4.

### What will not work

**Vercel, Netlify, Cloudflare Workers, AWS Lambda, and other
function-per-request platforms.** They cannot hold a gateway connection, and
they have no persistent local disk. This is not a limitation worth working
around: Mergecord is a daemon, not a web app.

**Anything with an ephemeral filesystem and no volume**, including Heroku-style
dynos, unless you attach real storage. You will lose every account link on each
deploy.

**DigitalOcean App Platform specifically**, which is worth naming because it
looks like it should work. It happily runs a long-lived worker, so the gateway
connection is not the problem — the filesystem is. DigitalOcean's own
documentation is blunt about it: *"Data in the host instance's local filesystem
is permanently lost after deployments and other container replacements."* There
are no attachable volumes. SQLite would be wiped on every deploy, taking every
account link with it, and the failure is silent — the bot comes back up
perfectly happy and simply does not know anybody any more.

Running there would mean a PostgreSQL implementation of the `Store` interface
plus a Managed Database. The interface was designed to allow exactly that, but
only SQLite is implemented today, and a managed Postgres costs more per month
than the Droplet that would not have needed one. Take the Droplet.

## Build somewhere else

Nothing should ever be compiled on the machine running the bot. A build is a
short burst of heavy work — dependency installation, a TypeScript compile, a
`better-sqlite3` native build — and sizing a server for a burst it does once a
month means paying continuously for something you need briefly.

Build in CI, publish an image, and let the server pull a finished artifact.
That decouples what the build wants from what the bot needs, and a broken build
then fails in CI rather than halfway through a deploy on the machine that is
supposed to be serving.

The repository ships two workflows:

- **`.github/workflows/ci.yml`** — typecheck, tests, and a Docker build on every
  push and pull request, so a broken image is caught before a release rather
  than at deploy time.
- **`.github/workflows/release.yml`** — builds and pushes to GHCR on a `v*` tag.

Deploying is then a pull:

```console
$ docker pull ghcr.io/jdkato/mergecord:latest
$ docker rm -f mergecord
$ docker run -d --name mergecord \
    --restart unless-stopped \
    -p 3000:3000 \
    -v mergecord-data:/data \
    --env-file .env \
    ghcr.io/jdkato/mergecord:latest
```

Building from source on the server still works and is fine on a machine with
headroom. It is just not the thing to size the server around.

### If the repository is private

Both paths need credentials on the server, which is easy to forget until a
deploy fails at 2am.

An image published from a private repository is private too, so the host has to
authenticate before it can pull. Use a classic personal access token with
`read:packages` — nothing more; it does not need write access to anything:

```console
$ echo "$GHCR_TOKEN" | docker login ghcr.io -u YOUR_USERNAME --password-stdin
```

Cloning from source likewise needs either that token or a deploy key on the
repository. A read-only deploy key is the better choice for a server: it is
scoped to the one repository and cannot be used anywhere else.

Actions minutes are also metered on private repositories. The CI workflow
therefore builds the container image only on pushes to `main`, not on every
pull request — a broken Dockerfile is still caught before any release, which is
the part that matters.

## Credentials in detail

The walkthrough tells you what to click. This is the same four things with the
reasoning, for when you want to narrow a scope or understand a failure.

### 1. A Discord application

Create one at <https://discord.com/developers/applications>. From **Bot**, copy
the token; from **General Information**, the application ID.

Invite it with the `bot` and `applications.commands` scopes and these
permissions:

- Manage Roles
- Send Messages
- Embed Links
- Create Public Threads and Manage Threads — for release discussion threads
- Manage Events — only if you sync project events

**Move the bot's role above every role it manages** in Server Settings → Roles.
Discord refuses role changes above the bot's own position. Mergecord reports
roles it cannot manage at startup rather than failing quietly later.

**Server Members Intent** must be enabled under Bot → Privileged Gateway
Intents *only* if you set `onboarding.welcome_channel`. Leave that unset and no
privileged intent is requested at all.

### 2. A GitHub token

What it needs depends on which features you turn on:

| Feature | Access |
| --- | --- |
| Repositories, releases, issues, contributions | Contents: read, Metadata: read |
| GitHub Sponsors | `read:org` + `read:user` on a **classic** token |
| `github.external_repositories` | Read of repositories **outside** the organization |
| Escalation (Discord → issue) | Issues: write |
| Showcase and FAQ promotion | Contents: write, Pull requests: write |

Everything except those last three works read-only. If you do not want the bot
able to write to your repositories, leave escalation, showcase, and FAQ
unconfigured and use a read-only token.

Sponsors is the awkward one: the GraphQL sponsorship API wants a classic token
with `read:org` and `read:user`. If `/sponsors` comes back empty while the collective shows
backers, that scope is the first thing to check — the sync logs the failure and
carries on rather than wiping stored sponsors.

`external_repositories` is the other one to watch. A classic token with `repo`
reads any public repository; a fine-grained token scoped to your organization
cannot see outside it, and GitHub answers a repository you may not read with a
404 rather than a refusal. Third-party repositories have no webhook to fall
back on, so a token that cannot read one means its releases are never
announced. `/setup` names any that cannot be read, and the bot logs each one
once — on the first poll after it starts, and not again until it clears.

### 3. A GitHub OAuth app, for `/link github`

Create one under Developer settings → OAuth Apps. Set the callback URL to
`https://your-host/oauth/github/callback`. Copy the client ID and secret.

Mergecord only ever requests `read:user`, and stores the resulting GitHub user
ID — never a token, never an email address.

### 4. A GitHub webhook, optional but recommended

In each repository (or at the organization level), add a webhook pointing at
`https://your-host/webhooks/github`, content type `application/json`, with a
secret you also set as `GITHUB_WEBHOOK_SECRET`. Subscribe to **Releases**,
**Pull requests**, and **Sponsorships**.

Deliveries are refused outright when no secret is configured, since anyone
could otherwise forge project events.

## Running it

The walkthrough covers first setup. Three things about it are worth stating
once rather than in passing:

- **`config/mergecord.yml` is meant to be committed.** It holds no secrets, and
  version-controlling it is the point. `.env` is not, and is gitignored.
- **Two starting templates ship.** `mergecord.minimal.yml` is what the
  walkthrough uses — the smallest thing that runs.
  `mergecord.example.yml` has every option with comments, to copy blocks from.
- **Re-run `npm run register-commands` whenever role definitions change**,
  since `/recognize` builds its choices from your config. Commands register to
  one guild, so they appear immediately rather than after an hour.

### Running under systemd

```ini
# /etc/systemd/system/mergecord.service
[Unit]
Description=Mergecord
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=mergecord
WorkingDirectory=/opt/mergecord
EnvironmentFile=/opt/mergecord/.env
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=10

# The database and nothing else needs to be writable.
ProtectSystem=strict
ReadWritePaths=/var/lib/mergecord
PrivateTmp=true
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

With `DATABASE_PATH=/var/lib/mergecord/mergecord.db` in the environment file.

### Putting TLS in front

Any reverse proxy works. Caddy needs three lines:

```caddyfile
mergecord.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Only `/webhooks/github`, `/oauth/github/callback`, and `/healthz` are served;
everything else returns 404.

## Checking it worked

Startup logs tell you most of what you need:

```
INFO  Starting Mergecord project=Vale organization=vale-cli repositories=3 roles=8
INFO  HTTP server listening port=3000
INFO  Connected to Discord user=mergecord#1234
```

Warnings at startup are deliberate and worth reading — they name features that
are off and why, rather than failing:

- `Account linking is disabled` — OAuth variables or `PUBLIC_URL` are unset
- `GITHUB_WEBHOOK_SECRET is not set` — deliveries will be refused
- `These roles sit at or above the bot's own role` — move the bot's role up
- `These configured roles do not exist in the guild` — create them, or fix the names

Then:

```console
$ curl https://your-host/healthz
ok
```

And in Discord, `/project` should return real numbers. The first reconciliation
runs at startup, so counts populate within a minute or two of first launch.

## Operations

### What to back up

Most of the database rebuilds itself. Contributions, sponsorships, and the
package registry are all re-derived from GitHub on the next reconciliation
sweep. Two things are not:

- **`identity_links`** — the Discord ↔ GitHub mapping. Lose it and every member
  has to run `/link github` again. There is no way to reconstruct it.
- **`manual_grants`** — roles a maintainer granted by hand for work GitHub
  cannot see. Nothing else records that judgement.

The rest of the tables are announcement claims. Losing them is not fatal but is
visible: a lost claim means a release gets announced twice, a new contributor
gets welcomed twice, or a project event is duplicated in Discord.

The database runs in WAL mode, so copying the file while the bot is running can
capture an inconsistent snapshot. Use SQLite's own backup:

```console
$ sqlite3 /var/lib/mergecord/mergecord.db ".backup '/backups/mergecord-$(date +%F).db'"
```

### Upgrading

Pull the new image and recreate the container. From source instead:

```console
$ git pull && npm ci && npm run build
$ sudo systemctl restart mergecord
```

Migrations run automatically at startup and are forward-only. Back up first if
the release notes mention a schema change.

### What to watch

The reconciliation sweep is the health signal that matters. It runs hourly by
default and logs a summary:

```
INFO  Reconciliation complete membersChecked=214 rolesAdded=3 rolesRemoved=1 contributors=214
```

If that stops appearing, roles have stopped tracking reality even though the
bot still answers commands.

## Troubleshooting

**`Used disallowed intents` at startup.** You set `onboarding.welcome_channel`,
which needs Server Members Intent enabled in the developer portal. Either
enable it or unset the welcome channel.

**Commands do not appear in Discord.** Run `npm run register-commands`. If they
still do not, check that `DISCORD_APPLICATION_ID` matches the bot you invited
and that the invite included the `applications.commands` scope.

**Roles are never assigned.** Almost always role position: the bot's own role
must sit above every role it manages. Startup logs name any it cannot manage.
Failing that, check the member has linked GitHub — without a link there is no
identity to evaluate.

**`/sponsors` is empty but the collective has backers.** Usually token scope;
GitHub Sponsors needs a classic token with `read:org` and `read:user`. The sync logs the
failure and deliberately leaves stored sponsors untouched, so an API problem
never looks like everybody cancelling at once.

**Third-party releases never appear in the feed.** Releases from
`github.external_repositories` arrive only through the fifteen-minute poll —
unlike the project's own, which also arrive by webhook — so anything that stops
the poll reading a repository stops its releases entirely. Run `/setup`: it
reports third-party repositories the token cannot read. The logs carry the same
thing:

```
ERROR Cannot read a third-party repository, so its releases will never reach the feed repository=owner/name
```

If the repository reads fine, check `Seeded existing releases without
announcing them` — a repository is silently caught up the first time it is
seen, and if that line names the same repository on every start, the SQLite
database is not surviving restarts and the volume is not mounted where
`DATABASE_PATH` points.

**Webhooks return 503.** `GITHUB_WEBHOOK_SECRET` is not set. Unverified
deliveries are refused rather than trusted.

**Webhooks return 401.** The secret in GitHub does not match the one in the
environment.

**`/link github` says linking is not configured.** All three of
`GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, and `PUBLIC_URL` must
be set, and the OAuth app's callback must exactly match
`$PUBLIC_URL/oauth/github/callback`.

**Escalation fails with a message about write access.** The token is read-only.
Escalation, showcase, and FAQ promotion are the only features that write to
GitHub; everything else works read-only by design.

**`/docs` results link somewhere that 404s.** `gitbook.site_url` is pointing at
the wrong host. It must be where the documentation is *published*, which is not
necessarily the project's main domain.

**Everything is announced twice.** Two instances are running. Check for an old
process, a second container, or a host that started a replacement without
stopping the original.
