#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildPrompt, runCodex, type CodexOptions, type ReviewTarget } from "./codex.js";

const server = new McpServer({
  name: "codex-mcp",
  version: "1.1.0",
});

// Values end up in Codex argv; no leading "-" so they can't be read as flags.
const safeArg = /^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/;

const model = z
  .string()
  .regex(safeArg, "Invalid model name")
  .optional()
  .describe("Model to use (defaults to ~/.codex/config.toml)");

const reasoningEffort = z
  .enum(["low", "medium", "high", "xhigh"])
  .default("high")
  .describe("Reasoning effort (default high). Use xhigh for the most thorough reviews, low for quick questions.");

const cwd = z
  .string()
  .optional()
  .describe("Directory Codex runs in (defaults to the server's working directory, usually the project root)");

async function respond(prompt: string, options: CodexOptions) {
  try {
    const result = await runCodex(prompt, options);
    return {
      content: [{ type: "text" as const, text: result }],
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      content: [{ type: "text" as const, text: `Error: ${errorMessage}` }],
      isError: true,
    };
  }
}

server.registerTool(
  "codex",
  {
    description:
      "Send a prompt to Codex CLI. Use for code reviews, explanations, or general queries. " +
      "Codex runs read-only in the working directory and can open files itself, so reference paths instead of pasting whole files.",
    inputSchema: {
      prompt: z.string().describe("Instructions for Codex"),
      code: z.string().optional().describe("Code to analyze (can include multiple files with headers like '// file: path')"),
      context: z.string().optional().describe("Additional context (project info, conventions, focus areas)"),
      model,
      reasoning_effort: reasoningEffort,
      cwd,
    },
  },
  async ({ prompt, code, context, model, reasoning_effort, cwd }) =>
    respond(buildPrompt(prompt, code, context), { model, reasoningEffort: reasoning_effort, cwd })
);

server.registerTool(
  "codex_review",
  {
    description:
      "Run Codex's built-in code review (codex exec review) on a git repo: uncommitted changes, a branch diff against a base, a single commit, " +
      "or a custom review described in `instructions`. Returns prioritized findings. Read-only.",
    inputSchema: {
      target: z
        .enum(["uncommitted", "base", "commit", "custom"])
        .describe(
          "uncommitted: staged, unstaged and untracked changes; base: current branch vs `base`; commit: changes in `commit`; " +
            "custom: review whatever `instructions` describe"
        ),
      base: z.string().regex(safeArg, "Invalid branch name").optional().describe("Base branch, required when target is 'base'"),
      commit: z.string().regex(/^[0-9a-fA-F]{4,40}$/, "Invalid commit SHA").optional().describe("Commit SHA, required when target is 'commit'"),
      instructions: z
        .string()
        .optional()
        .describe("Review prompt, required when target is 'custom'. Codex rejects instructions with the other targets."),
      model,
      reasoning_effort: reasoningEffort,
      cwd,
    },
  },
  async ({ target, base, commit, instructions, model, reasoning_effort, cwd }) => {
    let review: ReviewTarget;
    if (target === "base") {
      if (!base) return { content: [{ type: "text", text: "Error: `base` is required when target is 'base'" }], isError: true };
      review = { kind: "base", branch: base };
    } else if (target === "commit") {
      if (!commit) return { content: [{ type: "text", text: "Error: `commit` is required when target is 'commit'" }], isError: true };
      review = { kind: "commit", sha: commit };
    } else if (target === "custom") {
      if (!instructions) return { content: [{ type: "text", text: "Error: `instructions` is required when target is 'custom'" }], isError: true };
      review = { kind: "custom" };
    } else {
      review = { kind: "uncommitted" };
    }

    if (target !== "custom" && instructions) {
      return { content: [{ type: "text", text: "Error: Codex only accepts `instructions` with target 'custom'" }], isError: true };
    }

    return respond(instructions ?? "", { review, model, reasoningEffort: reasoning_effort, cwd });
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Codex MCP server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
