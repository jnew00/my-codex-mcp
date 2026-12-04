# codex-mcp

MCP server wrapping the [Codex CLI](https://github.com/openai/codex) for code reviews and queries.

## Prerequisites

Install the Codex CLI:
```bash
npm install -g @openai/codex
```

## Installation

```bash
git clone git@github.com:jnew00/my-codex-mcp.git
cd my-codex-mcp
npm install
npm run build
```

Then register it with Claude Code:
```bash
claude mcp add --scope user codex -- node /path/to/my-codex-mcp/dist/index.js
```

## Tools

Codex runs with `--ephemeral` and a read-only sandbox, whatever `~/.codex/config.toml` says. It can read the repo in its working directory, so it can open files itself; it can't run anything that writes, including most test runners. The sandbox doesn't cover MCP servers or ChatGPT apps, so Codex also runs with `--ignore-user-config` and apps turned off: it can't call your MCP servers, plugins or connectors. The server reads `model` from `config.toml` itself and passes it as the default.

The tools list the models from `codex debug models`, with each model's description and reasoning levels, so the calling agent can pick a model and effort per task. A level the chosen model doesn't support is rejected before Codex starts. Calls time out after 20 minutes, and cancelling a call stops Codex. Each result ends with a line naming the model, effort, duration and token counts, e.g. `[codex: gpt-6.2-sol · effort high · 1m 42s · 31.2k in / 812 out tokens]`.

### `codex`

Send a prompt to Codex CLI.

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `prompt` | string | Yes | Instructions for Codex |
| `code` | string | No | Code to analyze |
| `context` | string | No | Additional context |
| `model` | string | No | One of the models Codex lists. Defaults to `model` in `~/.codex/config.toml` |
| `reasoning_effort` | `low` \| `medium` \| `high` \| `xhigh` \| `max` \| `ultra` | No | Defaults to `high` |
| `cwd` | string | No | Directory Codex runs in |

```json
{
  "prompt": "Review src/auth.ts for security issues",
  "context": "Node.js backend, security-critical"
}
```

### `codex_review`

Runs Codex's built-in review mode (`codex exec review`).

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `target` | `uncommitted` \| `base` \| `commit` \| `custom` | Yes | What to review |
| `base` | string | For `base` | Branch to diff against |
| `commit` | string | For `commit` | Commit SHA |
| `instructions` | string | For `custom` | Review prompt. Codex rejects it with the other targets |
| `model` | string | No | Same as above |
| `reasoning_effort` | `low` \| `medium` \| `high` \| `xhigh` \| `max` \| `ultra` | No | Defaults to `high` |
| `cwd` | string | No | Repo to review (defaults to the server's working directory) |

```json
{ "target": "base", "base": "main" }
```

## Development

```bash
npm test                  # Unit tests
npm run test:integration  # Integration tests (calls Codex CLI)
npm run build             # Build TypeScript
```

Enable the gitleaks pre-commit hook once per clone: `git config core.hooksPath .githooks`.
