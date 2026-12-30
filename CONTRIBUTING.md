# Contributing

Bug reports and pull requests are welcome. For a large change, open an issue first so we can agree on it before you spend the time.

## Build it

You need a Mac, Node 22.22 or newer, [pnpm](https://pnpm.io/) and the Xcode command line tools (`xcode-select --install`).

```sh
pnpm install
pnpm desktop
```

`pnpm desktop` builds the app into `dist-desktop/` and opens it. Install and sign in to at least one agent, such as [Claude Code](https://claude.com/claude-code) or [Codex](https://github.com/openai/codex). For the terminal version, run `node bin/skimpcode.mjs`.

| Folder | What it holds |
| :-- | :-- |
| `islx-commercial/surfaces/` | Where the desktop app starts |
| `electron/` | The app's main process: agents, files, Git, browser, checks |
| `src/workspace-product/` | The window: React |
| `packages/workspace-host/` | Conversations, turns and sessions |
| `bin/` | The `skimpcode` command |
| `tests/` | Tests |

"ISLX" in names is what the project was called before.

## Send a change

1. Write a test that fails, then make it pass.
2. Run the checks:

   ```sh
   pnpm typecheck
   pnpm test
   pnpm test:app
   ```

3. Keep the pull request to one change, and say what a user will notice.

Tests must not use a real account or spend money. They run against stand-ins for the agents.

This repository is made from a private one that also holds the closed parts. A merged pull request is carried over there, and comes back with the next release.

By sending a contribution you agree that it is under the [Apache 2.0 license](LICENSE).
