# codex-mcp — agent notes

## Build & test
- Jason's Claude Code runs this server from source: `tsx src/index.ts` (user-level
  `mcpServers` entry `my-codex-mcp`), not `dist/`. Source edits are live on the next
  Claude Code restart; `npm run build` doesn't affect it. If the server stops connecting,
  check `node_modules/` exists before blaming a Codex CLI change.
- `npm run test:integration` calls the real Codex CLI: it needs `codex` logged in and
  spends API quota. `npm test` excludes it.

## Invariants
- `spawn("codex", args)` stays without `shell: true`. Tool inputs end up in argv, so a
  shell would make them injectable.
- Every string input that lands in argv (`model`, `base`, `commit`) is validated in
  `src/index.ts` (`safeArg` or the SHA regex), so no value can start with `-` and be read
  as a flag. New argv inputs get the same treatment.
- `buildCodexArgs` pins `--ephemeral` and `sandbox_mode="read-only"` regardless of
  `~/.codex/config.toml`. Don't make either configurable.
- It also passes `--ignore-user-config` and `-c features.apps=false`: the sandbox doesn't
  cover MCP servers or ChatGPT apps, and without these Codex can call the user's servers,
  plugins and connectors. Per-server `-c mcp_servers.<name>.enabled=false` doesn't work for
  plugin-provided servers (Codex fails with "invalid transport"). Since the user config is
  skipped, `respond` reads the default `model` from `config.toml` (`configuredModel`).
- The model enum and its descriptions come from `codex debug models` at startup
  (`loadModelCatalog`); if that fails, `model` falls back to a `safeArg` string.
- Tool handlers pass the SDK's `signal` to `runCodex`, which kills Codex on abort. Without
  it a cancelled call keeps running, and spending quota, until the 20-minute timeout.
- `parseCodexOutput` keys on Codex's JSONL events (`thread.started`, `item.completed` with
  `agent_message`, `turn.failed`, `error`). An `error` event is a transient retry unless no
  answer arrives; treating it as fatal breaks reviews that recovered.
- Keep `proc.stdin.on("error", ...)`: Codex can exit before draining stdin, and the
  unhandled EPIPE kills the whole MCP server.
- The version string lives in both `package.json` and the `McpServer` constructor in
  `src/index.ts`; bump both.

## Architecture diagram

`docs/architecture.json` is the Archify spec for the system overview
(MCP client to McpServer, the two tool handlers, runCodex spawning the Codex
CLI in its read-only sandbox, and the JSONL parser), with file:line sources
pinned to a commit. If a change adds, removes, or rewires a top-level
component, external service, or trust boundary, update the spec after
committing it: re-pin `meta.repository.revision` to that commit, fix the
affected nodes, edges, and sources, re-render with the `archify` skill
(`finalize ... --repo-root .`), and commit the spec. Internal refactors and
shifted line numbers don't need it. Rendered HTML goes in `.archify/`
(gitignored).
