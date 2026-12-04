import { describe, it, expect } from "vitest";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  parseCodexOutput,
  buildPrompt,
  buildCodexArgs,
  parseModelCatalog,
  parseConfiguredModel,
  runCodex,
  formatRunFooter,
} from "../codex.js";

describe("parseCodexOutput", () => {
  it("should parse successful response", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Hello world"}}
{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":10}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("Hello world");
    expect(result.error).toBeNull();
    expect(result.threadId).toBe("abc-123");
    expect(result.events).toHaveLength(4);
  });

  it("should parse error response", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"turn.started"}
{"type":"error","message":"Model not found"}
{"type":"turn.failed","error":{"message":"Model not found"}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBeNull();
    expect(result.error).toBe("Model not found");
    expect(result.threadId).toBe("abc-123");
  });

  it("should handle turn.failed without prior error event", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"turn.started"}
{"type":"turn.failed","error":{"message":"Connection timeout"}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBeNull();
    expect(result.error).toBe("Connection timeout");
  });

  it("should handle empty response", () => {
    const output = "";

    const result = parseCodexOutput(output);

    expect(result.text).toBeNull();
    expect(result.error).toBeNull();
    expect(result.events).toHaveLength(0);
  });

  it("should skip non-JSON lines", () => {
    const output = `Some random text
{"type":"thread.started","thread_id":"abc-123"}
More random text
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Result"}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("Result");
    expect(result.events).toHaveLength(2);
  });

  it("should handle response with empty text", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":""}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("");
    expect(result.error).toBeNull();
  });

  it("should handle multiple item.completed events (use last)", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"First"}}
{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Second"}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("Second");
  });

  it("should ignore non-agent_message items", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"item.completed","item":{"id":"item_0","type":"tool_call","text":"ignored"}}
{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Actual response"}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("Actual response");
  });

  it("should handle malformed JSON gracefully", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{invalid json here}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"OK"}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("OK");
    expect(result.events).toHaveLength(2);
  });

  it("should ignore transient error events when a response arrives", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"error","message":"Reconnecting... 1/5"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Done"}}
{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":10}}`;

    const result = parseCodexOutput(output);

    expect(result.text).toBe("Done");
    expect(result.error).toBeNull();
  });

  it("should extract usage stats", () => {
    const output = `{"type":"thread.started","thread_id":"abc-123"}
{"type":"item.completed","item":{"type":"agent_message","text":"Hi"}}
{"type":"turn.completed","usage":{"input_tokens":500,"cached_input_tokens":200,"output_tokens":50}}`;

    const result = parseCodexOutput(output);
    const turnCompleted = result.events.find((e) => e.type === "turn.completed");

    expect(turnCompleted?.usage?.input_tokens).toBe(500);
    expect(turnCompleted?.usage?.cached_input_tokens).toBe(200);
    expect(turnCompleted?.usage?.output_tokens).toBe(50);
    expect(result.usage).toEqual({ input_tokens: 500, cached_input_tokens: 200, output_tokens: 50 });
  });
});

describe("buildPrompt", () => {
  it("should build prompt with only prompt text", () => {
    const result = buildPrompt("Review this code");

    expect(result).toBe("Review this code");
  });

  it("should build prompt with code", () => {
    const result = buildPrompt("Review this code", "const x = 1;");

    expect(result).toBe(`Review this code

\`\`\`
const x = 1;
\`\`\``);
  });

  it("should build prompt with context", () => {
    const result = buildPrompt("Review this code", undefined, "This is a React app");

    expect(result).toBe(`This is a React app

Review this code`);
  });

  it("should build prompt with all components", () => {
    const result = buildPrompt(
      "Review for security issues",
      "const password = '123';",
      "Node.js backend"
    );

    expect(result).toBe(`Node.js backend

Review for security issues

\`\`\`
const password = '123';
\`\`\``);
  });

  it("should handle multi-line code", () => {
    const code = `function add(a, b) {
  return a + b;
}`;
    const result = buildPrompt("Explain", code);

    expect(result).toContain("```\nfunction add(a, b) {");
    expect(result).toContain("}\n```");
  });

  it("should handle code with multiple files", () => {
    const code = `// file: src/a.ts
export const a = 1;

// file: src/b.ts
import { a } from './a';`;
    const result = buildPrompt("Review", code);

    expect(result).toContain("// file: src/a.ts");
    expect(result).toContain("// file: src/b.ts");
  });
});

describe("buildCodexArgs", () => {
  const base = [
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    "-c",
    'sandbox_mode="read-only"',
    "--ignore-user-config",
    "-c",
    "features.apps=false",
  ];

  it("should build args without model", () => {
    expect(buildCodexArgs()).toEqual(["exec", ...base, "-"]);
  });

  it("should build args with model and reasoning effort", () => {
    const args = buildCodexArgs({ model: "gpt-5.5", reasoningEffort: "high" });

    expect(args).toEqual(["exec", ...base, "--model=gpt-5.5", "-c", 'model_reasoning_effort="high"', "-"]);
  });

  it("should always end with stdin flag", () => {
    const args = buildCodexArgs({ model: "some-model" });

    expect(args[args.length - 1]).toBe("-");
  });

  it("should build review args for each target", () => {
    expect(buildCodexArgs({ review: { kind: "uncommitted" } }, false)).toEqual(["exec", "review", "--uncommitted", ...base]);
    expect(buildCodexArgs({ review: { kind: "base", branch: "main" } }, false)).toEqual(["exec", "review", "--base=main", ...base]);
    expect(buildCodexArgs({ review: { kind: "commit", sha: "abc1234" } }, false)).toEqual(["exec", "review", "--commit=abc1234", ...base]);
    expect(buildCodexArgs({ review: { kind: "custom" } })).toEqual(["exec", "review", ...base, "-"]);
  });
});

describe("parseModelCatalog", () => {
  it("keeps listed models, best first, with their efforts", () => {
    const json = JSON.stringify({
      models: [
        { slug: "b", visibility: "list", priority: 2, description: "B", supported_reasoning_levels: [{ effort: "low" }] },
        { slug: "hidden", visibility: "hide", priority: 0, supported_reasoning_levels: [] },
        { slug: "a", visibility: "list", priority: 1, description: "A", supported_reasoning_levels: [{ effort: "low" }, { effort: "ultra" }] },
      ],
    });

    expect(parseModelCatalog(json)).toEqual([
      { slug: "a", description: "A", efforts: ["low", "ultra"] },
      { slug: "b", description: "B", efforts: ["low"] },
    ]);
  });

  it("returns nothing for output it can't parse", () => {
    expect(parseModelCatalog("not json")).toEqual([]);
  });
});

describe("parseConfiguredModel", () => {
  it("reads the top-level model, not one inside a table", () => {
    const toml = 'personality = "x"\nmodel = "gpt-a"\n\n[profiles.fast]\nmodel = "gpt-b"\n';
    expect(parseConfiguredModel(toml)).toBe("gpt-a");
    expect(parseConfiguredModel('[profiles.fast]\nmodel = "gpt-b"\n')).toBeUndefined();
  });
});

describe("runCodex cancellation", () => {
  it("kills Codex when the call is aborted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fake-codex-"));
    const marker = join(dir, "terminated");
    writeFileSync(join(dir, "codex"), `#!/bin/sh\ntrap 'touch "${marker}"; exit 143' TERM\nsleep 30 &\nwait\n`);
    chmodSync(join(dir, "codex"), 0o755);

    const originalPath = process.env.PATH;
    process.env.PATH = `${dir}:${originalPath}`;
    try {
      const controller = new AbortController();
      const call = runCodex("hello", { signal: controller.signal });
      await new Promise((r) => setTimeout(r, 200));
      controller.abort();

      await expect(call).rejects.toThrow("cancelled");
      await new Promise((r) => setTimeout(r, 200));
      expect(existsSync(marker)).toBe(true);
    } finally {
      process.env.PATH = originalPath;
    }
  });
});

describe("formatRunFooter", () => {
  it("names the model, effort, duration and tokens", () => {
    const usage = { input_tokens: 31_234, output_tokens: 812 };
    expect(formatRunFooter({ model: "gpt-6.2-sol", effort: "high", ms: 102_400, usage })).toBe(
      "[codex: gpt-6.2-sol · effort high · 1m 42s · 31.2k in / 812 out tokens]"
    );
    expect(formatRunFooter({ ms: 4_000, usage: null })).toBe("[codex: Codex default model · effort default · 4s]");
  });
});
