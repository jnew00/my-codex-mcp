# Codex MCP Wrapper Design

**Date:** 2026-01-23
**Status:** Validated

## Summary

A simple MCP server that wraps the Codex CLI, exposing a single `codex` tool for code reviews and general queries. Designed for integration into Claude Code sessions and PASIV skills (replacing the broken OpenAI Codex MCP).

## Goals

- Provide a simple request/response interface to Codex (no turn-based threads)
- Enable code reviews by passing code + instructions, getting review text back
- Support model selection and additional context
- Integrate seamlessly with PASIV skills (3pass-review, codex-review)

## Non-Goals (Out of Scope)

- Multi-turn conversations (single request/response only)
- Git-aware reviews (`codex review` subcommand) - can add later if needed
- Image attachments
- Streaming responses (wait for full response)

## Architecture

```
┌─────────────────┐     stdio      ┌─────────────────┐
│  Claude Code    │◄──────────────►│  codex-mcp      │
│  (MCP Client)   │                │  (MCP Server)   │
└─────────────────┘                └────────┬────────┘
                                            │
                                            │ spawn + stdin/stdout
                                            ▼
                                   ┌─────────────────┐
                                   │  codex exec     │
                                   │  (CLI)          │
                                   └─────────────────┘
```

**Components:**
1. **MCP Server** - TypeScript, uses `@modelcontextprotocol/sdk`
2. **Tool Handler** - Builds prompt, spawns codex exec, parses response
3. **Codex CLI** - Invoked via `codex exec --json --skip-git-repo-check`

## Tool Interface

### `codex`

**Parameters:**
| Name | Type | Required | Description |
|------|------|----------|-------------|
| `prompt` | string | Yes | Instructions for Codex |
| `code` | string | No | Code to analyze (can include multiple files with headers) |
| `model` | string | No | Model to use (defaults to config default) |
| `context` | string | No | Additional context (project info, conventions, focus areas) |

**Returns:** String containing Codex's response

**Example call:**
```json
{
  "prompt": "Review this code for security issues and performance problems",
  "code": "// file: src/auth.ts\nfunction login(user, pass) {\n  return db.query(`SELECT * FROM users WHERE name='${user}'`);\n}",
  "context": "This is a Node.js backend. Focus on SQL injection and input validation."
}
```

## Key Flows

### Code Review Flow

1. MCP client calls `codex` tool with prompt, code, optional model/context
2. Server builds combined prompt:
   ```
   {context}

   {prompt}

   ```code
   {code}
   ```
   ```
3. Server spawns: `codex exec --json --skip-git-repo-check [-m model] -`
4. Server pipes combined prompt to stdin
5. Server reads JSONL from stdout
6. Server finds `item.completed` event with `type: "agent_message"`
7. Server returns `item.text` to client

### Error Handling

- **Codex not found:** Return error "Codex CLI not found. Install with: npm install -g @openai/codex"
- **Codex error (non-zero exit):** Parse JSONL for `type: "error"` event, return message
- **Timeout:** Kill process after 5 minutes, return timeout error
- **No response:** Return error "No response received from Codex"

## Edge Cases

- **Empty code:** Valid - just sends prompt (general query mode)
- **Large code:** No explicit limit - Codex will handle token limits
- **Invalid model:** Codex returns error, we pass it through
- **Codex updates:** Shell function auto-updates, MCP just calls `codex`

## Project Structure

```
codex-mcp/
├── package.json
├── tsconfig.json
├── src/
│   └── index.ts      # MCP server + tool handler
└── docs/
    └── designs/
        └── 2026-01-23-codex-mcp-wrapper.md
```

## Dependencies

```json
{
  "@modelcontextprotocol/sdk": "^1.0.0",
  "typescript": "^5.0.0"
}
```

## Open Questions

None - design is straightforward.

## Next Steps

- [ ] Create issues with `/backlog docs/designs/2026-01-23-codex-mcp-wrapper.md`
- [ ] Or implement directly with `/start`
