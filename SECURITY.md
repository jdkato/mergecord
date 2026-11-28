# Security policy

Mergecord holds a Discord bot token, a GitHub token, OAuth client secrets, and
a webhook secret, and it accepts requests from the internet. Reports about any
of that are very welcome.

## Reporting a vulnerability

Please **do not open a public issue.** Report it privately through GitHub
instead: go to the repository's **Security** tab and choose **Report a
vulnerability**.

Include what you found, how to reproduce it, and what an attacker could do with
it. You should hear back within a few days. Once a fix is released, the
advisory is published with credit to you, unless you'd rather stay anonymous.

## Supported versions

Only the latest release gets security fixes. Deployments should track the
`latest` container image or the most recent tag.

## In scope

- Webhook signature verification and the HTTP endpoints
- The GitHub OAuth account-linking flow
- Anything that leaks tokens, secrets, or private sponsorship data
- Ways to make the bot grant roles or create GitHub issues it shouldn't

Misconfiguration of a particular deployment, such as a token with broader
scopes than the docs recommend, is out of scope. It's still worth mentioning if
the docs led you there.
