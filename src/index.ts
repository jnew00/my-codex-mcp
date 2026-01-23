#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildPrompt, runCodex } from "./codex.js";

const server = new McpServer({
  name: "codex-mcp",
  version: "1.0.0",
});

server.tool(
  "codex",
  "Send a prompt to Codex CLI. Use for code reviews, explanations, or general queries.",
  {
    prompt: z.string().describe("Instructions for Codex"),
    code: z.string().optional().describe("Code to analyze (can include multiple files with headers like '// file: path')"),
    model: z.string().optional().describe("Model to use (defaults to config default)"),
    context: z.string().optional().describe("Additional context (project info, conventions, focus areas)"),
  },
  async ({ prompt, code, model, context }) => {
    const fullPrompt = buildPrompt(prompt, code, context);

    try {
      const result = await runCodex(fullPrompt, { model });
      return {
        content: [{ type: "text", text: result }],
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: "text", text: `Error: ${errorMessage}` }],
        isError: true,
      };
    }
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
