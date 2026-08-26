# Deploying Forgecord

Forgecord is a small, long-lived Node process. Getting it running is mostly a
matter of picking somewhere that can keep a process alive and give it a little
persistent disk.

This guide covers what it needs, where to host it, how to set it up, and the
failure modes worth recognizing.

## What it needs

Four requirements decide which hosts work:

**A process that stays running.** Forgecord holds a WebSocket connection to
Discord's gateway. It is not a request/response service that can wake on
demand, which rules out most serverless platforms.

**A little persistent disk.** State lives in SQLite. If the filesystem resets
between deploys, everyone has to re-link their GitHub account.

**One instance, not several.** Two instances announce every release twice and
both answer every command. Forgecord does not coordinate across processes.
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
see [Build somewhere else](#build-somewhere-else). Forgecord needs a couple of
hundred megabytes at rest. Take the $6 tier if you want headroom, not because
you need it.

### Fly.io — good fit, minimal operations

Long-running processes, persistent volumes, TLS included. The one thing to get
right is stopping it from scaling to zero — a sleeping machine drops the
gateway connection.

```toml
# fly.toml
app = "forgecord"
primary_region = "iad"

[build]

[env]
  PORT = "3000"
  DATABASE_PATH = "/data/forgecord.db"
  CONFIG_PATH = "/app/config/forgecord.yml"

[mounts]
  source = "forgecord_data"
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
$ fly volumes create forgecord_data --size 1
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
$ docker build -t forgecord .
$ docker run -d --name forgecord \
    --restart unless-stopped \
    -p 3000:3000 \
    -v forgecord-data:/data \
    --env-file .env \
    forgecord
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
fit. Forgecord asks for two things more than that bot does, and both are where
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

**The wider caution is about what you would be storing there.** Forgecord holds
the Discord ↔ GitHub identity mapping for your whole community, and that is the
one thing no reconciliation can rebuild. A shared free panel with no backup
story, no volume snapshots, and terms that can change is a poor place to keep
it. For a project that has sponsors and a contributor base, a €4 VPS you
control is worth the €4.

### What will not work

**Vercel, Netlify, Cloudflare Workers, AWS Lambda, and other
function-per-request platforms.** They cannot hold a gateway connection, and
they have no persistent local disk. This is not a limitation worth working
around: Forgecord is a daemon, not a web app.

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
$ docker pull ghcr.io/jdkato/forgecord:latest
$ docker rm -f forgecord
$ docker run -d --name forgecord \
    --restart unless-stopped \
    -p 3000:3000 \
    -v forgecord-data:/data \
    --env-file .env \
    ghcr.io/jdkato/forgecord:latest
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

## Before you start

You need four things from Discord and GitHub.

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
Discord refuses role changes above the bot's own position. Forgecord reports
roles it cannot manage at startup rather than failing quietly later.

**Server Members Intent** must be enabled under Bot → Privileged Gateway
Intents *only* if you set `onboarding.welcome_channel`. Leave that unset and no
privileged intent is requested at all.

### 2. A GitHub token

What it needs depends on which features you turn on:

| Feature | Access |
| --- | --- |
| Repositories, releases, issues, contributions | Contents: read, Metadata: read |
| GitHub Sponsors | `read:org` on a **classic** token |
| Escalation (Discord → issue) | Issues: write |
| Showcase and FAQ promotion | Contents: write, Pull requests: write |

Everything except those last three works read-only. If you do not want the bot
able to write to your repositories, leave escalation, showcase, and FAQ
unconfigured and use a read-only token.

Sponsors is the awkward one: the GraphQL sponsorship API wants a classic token
with `read:org`. If `/sponsors` comes back empty while the collective shows
backers, that scope is the first thing to check — the sync logs the failure and
carries on rather than wiping stored sponsors.

### 3. A GitHub OAuth app, for `/link github`

Create one under Developer settings → OAuth Apps. Set the callback URL to
`https://your-host/oauth/github/callback`. Copy the client ID and secret.

Forgecord only ever requests `read:user`, and stores the resulting GitHub user
ID — never a token, never an email address.

### 4. A GitHub webhook, optional but recommended

In each repository (or at the organization level), add a webhook pointing at
`https://your-host/webhooks/github`, content type `application/json`, with a
secret you also set as `GITHUB_WEBHOOK_SECRET`. Subscribe to **Releases**,
**Pull requests**, and **Sponsorships**.

Deliveries are refused outright when no secret is configured, since anyone
could otherwise forge project events.

## Setting it up

Configuration is the same whether you run the published image or build from
source. For the image, you still want the repository for its templates:

```console
$ git clone https://github.com/jdkato/forgecord
$ cd forgecord
```

Add `npm install && npm run build` only if you intend to run from source.

Copy both templates and fill them in:

```console
$ cp config/forgecord.example.yml config/forgecord.yml
$ cp .env.example .env
```

`config/forgecord.yml` is meant to be committed — it holds no secrets, and
version-controlling it is the point. `.env` is not.

Create the Discord roles your config names, then register the commands:

```console
$ npm run register-commands
```

Commands are registered to the configured guild, so they appear immediately
rather than after an hour. **Re-run this whenever role definitions change**,
since `/recognize` builds its choices from your config.

Then start it:

```console
$ npm start
```

### Running under systemd

```ini
# /etc/systemd/system/forgecord.service
[Unit]
Description=Forgecord
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=forgecord
WorkingDirectory=/opt/forgecord
EnvironmentFile=/opt/forgecord/.env
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=10

# The database and nothing else needs to be writable.
ProtectSystem=strict
ReadWritePaths=/var/lib/forgecord
PrivateTmp=true
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

With `DATABASE_PATH=/var/lib/forgecord/forgecord.db` in the environment file.

### Putting TLS in front

Any reverse proxy works. Caddy needs three lines:

```caddyfile
forgecord.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Only `/webhooks/github`, `/oauth/github/callback`, and `/healthz` are served;
everything else returns 404.

## Checking it worked

Startup logs tell you most of what you need:

```
INFO  Starting Forgecord project=Vale organization=vale-cli repositories=3 roles=8
INFO  HTTP server listening port=3000
INFO  Connected to Discord user=forgecord#1234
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
$ sqlite3 /var/lib/forgecord/forgecord.db ".backup '/backups/forgecord-$(date +%F).db'"
```

### Upgrading

Pull the new image and recreate the container. From source instead:

```console
$ git pull && npm ci && npm run build
$ sudo systemctl restart forgecord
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
GitHub Sponsors needs a classic token with `read:org`. The sync logs the
failure and deliberately leaves stored sponsors untouched, so an API problem
never looks like everybody cancelling at once.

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
