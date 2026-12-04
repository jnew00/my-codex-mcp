#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  buildPrompt,
  configuredModel,
  formatRunFooter,
  loadModelCatalog,
  REASONING_EFFORTS,
  runCodex,
  type CodexOptions,
  type ReviewTarget,
} from "./codex.js";

const server = new McpServer({
  name: "codex-mcp",
  version: "1.3.0",
});

// Values end up in Codex argv; no leading "-" so they can't be read as flags.
const safeArg = /^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/;

// Read once at startup, so a Codex upgrade's new models appear after the client restarts the server.
const catalog = await loadModelCatalog();
const defaultModel = await configuredModel();

const modelGuide = catalog.map((m) => `${m.slug}: ${m.description} Efforts: ${m.efforts.join(", ")}.`).join("\n");

const modelDescription =
  `Codex model. Omit to use the default from ~/.codex/config.toml${defaultModel ? ` (${defaultModel})` : ""}. ` +
  "Pick another when the task calls for it; models are listed best first." +
  (modelGuide ? `\n${modelGuide}` : "");

const model = (
  catalog.length > 0
    ? z.enum(catalog.map((m) => m.slug) as [string, ...string[]])
    : z.string().regex(safeArg, "Invalid model name")
)
  .optional()
  .describe(modelDescription);

const reasoningEffort = z
  .enum(REASONING_EFFORTS)
  .default("high")
  .describe(
    "How hard Codex thinks; choose per task. low: quick lookups and simple questions. medium: explanations, small diffs. " +
      "high (default): normal code review. xhigh or max: security-sensitive code, concurrency, large or risky changes. " +
      "ultra: the hardest multi-part problems; slowest, delegates subtasks. Not every model supports every level (see model)."
  );

const cwd = z
  .string()
  .optional()
  .describe("Directory Codex runs in (defaults to the server's working directory, usually the project root)");

function errorResult(text: string) {
  return { content: [{ type: "text" as const, text: `Error: ${text}` }], isError: true };
}

async function respond(prompt: string, options: CodexOptions) {
  const model = options.model ?? (await configuredModel());
  const info = catalog.find((m) => m.slug === model);
  if (info && options.reasoningEffort && !info.efforts.includes(options.reasoningEffort)) {
    return errorResult(`${info.slug} doesn't support reasoning_effort "${options.reasoningEffort}"; use one of ${info.efforts.join(", ")}`);
  }

  const started = Date.now();
  try {
    const { text, usage } = await runCodex(prompt, { ...options, model });
    const footer = formatRunFooter({ model, effort: options.reasoningEffort, ms: Date.now() - started, usage });
    return {
      content: [{ type: "text" as const, text: `${text}\n\n${footer}` }],
    };
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

server.registerTool(
  "codex",
  {
    description:
      "Send a prompt to Codex CLI. Use for code reviews, explanations, or general queries. " +
      "Codex runs read-only in the working directory, without MCP servers or ChatGPT apps, and can open files itself, so reference paths instead of pasting whole files. " +
      "Choose model and reasoning_effort to fit the task.",
    inputSchema: {
      prompt: z.string().describe("Instructions for Codex"),
      code: z.string().optional().describe("Code to analyze (can include multiple files with headers like '// file: path')"),
      context: z.string().optional().describe("Additional context (project info, conventions, focus areas)"),
      model,
      reasoning_effort: reasoningEffort,
      cwd,
    },
  },
  async ({ prompt, code, context, model, reasoning_effort, cwd }, { signal }) =>
    respond(buildPrompt(prompt, code, context), { model, reasoningEffort: reasoning_effort, cwd, signal })
);

server.registerTool(
  "codex_review",
  {
    description:
      "Run Codex's built-in code review (codex exec review) on a git repo: uncommitted changes, a branch diff against a base, a single commit, " +
      "or a custom review described in `instructions`. Returns prioritized findings. Read-only. Choose model and reasoning_effort to fit the review.",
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
  async ({ target, base, commit, instructions, model, reasoning_effort, cwd }, { signal }) => {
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

    return respond(instructions ?? "", { review, model, reasoningEffort: reasoning_effort, cwd, signal });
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
