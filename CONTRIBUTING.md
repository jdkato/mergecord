# Contributing

Thanks for your interest in Mergecord. Bug reports, fixes, and documentation
improvements are all welcome.

## Before you start

For anything larger than a small fix, please open an issue first. The scope is
deliberately narrow (see "Design notes" and "Status" in the
[README](README.md)), so it's worth checking that a feature fits before you
build it.

## Setup

You need Node.js 22 or later.

```console
$ git clone https://github.com/jdkato/mergecord
$ cd mergecord
$ npm install
```

The tests need no Discord connection, tokens, or network access:

```console
$ npm test
$ npm run typecheck
```

To run the bot against a real server, follow [docs/deploying.md](docs/deploying.md)
to create a Discord application and fill in `.env` and `config/mergecord.yml`.
Then:

```console
$ npm run register-commands   # once, and again whenever a command changes
$ npm run dev                 # watch mode
```

Use a test server, not your project's real one. Reconciliation assigns and
removes roles.

## Pull requests

- Keep each pull request focused on one change.
- Add or update tests for logic changes. Tests sit next to the code as
  `*.test.ts` and run with `node:test`.
- Make sure `npm test` and `npm run typecheck` pass. CI runs both.
- If you change user-facing behavior, update the README or the deploy guide in
  the same pull request.

## License

Contributions are licensed under the project's [MIT License](LICENSE).
