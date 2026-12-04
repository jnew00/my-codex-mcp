import { execFile, spawn } from "child_process";
import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";

export interface CodexEvent {
  type: string;
  thread_id?: string;
  item?: {
    id?: string;
    type: string;
    text?: string;
  };
  message?: string;
  error?: {
    message: string;
  };
  usage?: {
    input_tokens: number;
    cached_input_tokens?: number;
    output_tokens: number;
  };
}

export type CodexUsage = NonNullable<CodexEvent["usage"]>;

export interface ParsedResponse {
  text: string | null;
  error: string | null;
  threadId: string | null;
  usage: CodexUsage | null;
  events: CodexEvent[];
}

export interface CodexResult {
  text: string;
  usage: CodexUsage | null;
}

function formatTokens(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
}

/** The line appended to each result, so the caller sees what ran and what it cost. */
export function formatRunFooter(run: { model?: string; effort?: string; ms: number; usage: CodexUsage | null }): string {
  const s = Math.round(run.ms / 1000);
  const duration = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  const tokens = run.usage
    ? ` · ${formatTokens(run.usage.input_tokens)} in / ${formatTokens(run.usage.output_tokens)} out tokens`
    : "";
  return `[codex: ${run.model ?? "Codex default model"} · effort ${run.effort ?? "default"} · ${duration}${tokens}]`;
}

export function parseCodexOutput(stdout: string): ParsedResponse {
  const lines = stdout.trim().split("\n");
  const events: CodexEvent[] = [];
  let responseText: string | null = null;
  let errorMessage: string | null = null;
  let threadId: string | null = null;
  let usage: CodexUsage | null = null;

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event: CodexEvent = JSON.parse(line);
      events.push(event);

      if (event.type === "thread.started" && event.thread_id) {
        threadId = event.thread_id;
      }

      if (event.type === "turn.completed" && event.usage) {
        usage = event.usage;
      }

      if (event.type === "item.completed" && event.item?.type === "agent_message") {
        responseText = event.item.text || "";
      }

      // Codex also emits "error" for transient stream retries that later
      // recover, so it only counts as a failure when no answer arrives.
      if (event.type === "error") {
        errorMessage = event.message || "Unknown error";
      }

      if (event.type === "turn.failed" && event.error) {
        errorMessage = event.error.message;
      }
    } catch {
      // Skip non-JSON lines
    }
  }

  const failed = events.some((e) => e.type === "turn.failed");
  if (responseText !== null && !failed) {
    errorMessage = null;
  }

  return { text: responseText, error: errorMessage, threadId, usage, events };
}

export function buildPrompt(prompt: string, code?: string, context?: string): string {
  const parts: string[] = [];

  if (context) {
    parts.push(context);
    parts.push("");
  }

  parts.push(prompt);

  if (code) {
    parts.push("");
    parts.push("```");
    parts.push(code);
    parts.push("```");
  }

  return parts.join("\n");
}

export const REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface ModelInfo {
  slug: string;
  description: string;
  efforts: string[];
}

/** Models Codex lists for selection (`visibility: "list"`), best first. */
export function parseModelCatalog(json: string): ModelInfo[] {
  try {
    const data = JSON.parse(json);
    const models: any[] = Array.isArray(data) ? data : (data.models ?? []);
    return models
      .filter((m) => m?.visibility === "list" && typeof m.slug === "string")
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((m) => ({
        slug: m.slug,
        description: m.description ?? "",
        efforts: (m.supported_reasoning_levels ?? []).map((l: { effort: string }) => l.effort),
      }));
  } catch {
    return [];
  }
}

/** The catalog from `codex debug models`; empty if Codex can't be run. */
export function loadModelCatalog(): Promise<ModelInfo[]> {
  return new Promise((resolve) => {
    execFile("codex", ["debug", "models"], { maxBuffer: 64 * 1024 * 1024, timeout: 15_000 }, (err, stdout) =>
      resolve(err ? [] : parseModelCatalog(stdout))
    );
  });
}

/** The top-level `model` key of a Codex config.toml (not one inside a table such as a profile). */
export function parseConfiguredModel(toml: string): string | undefined {
  const topLevel = toml.split(/^\s*\[/m)[0];
  return topLevel.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1];
}

/**
 * The default model from ~/.codex/config.toml. Codex runs with --ignore-user-config, so the
 * server reads this itself to keep the user's default.
 */
export async function configuredModel(): Promise<string | undefined> {
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
  try {
    return parseConfiguredModel(await readFile(join(codexHome, "config.toml"), "utf8"));
  } catch {
    return undefined;
  }
}

export type ReviewTarget =
  | { kind: "uncommitted" }
  | { kind: "base"; branch: string }
  | { kind: "commit"; sha: string }
  // Free-form review prompt; Codex won't combine one with the presets above
  | { kind: "custom" };

export interface CodexArgsOptions {
  model?: string;
  reasoningEffort?: ReasoningEffort;
  /** Use Codex's built-in review mode instead of a free-form prompt */
  review?: ReviewTarget;
}

export function buildCodexArgs(options: CodexArgsOptions = {}, readStdin = true): string[] {
  const { model, reasoningEffort, review } = options;
  const args = ["exec"];

  if (review) {
    args.push("review");
    if (review.kind === "uncommitted") args.push("--uncommitted");
    if (review.kind === "base") args.push(`--base=${review.branch}`);
    if (review.kind === "commit") args.push(`--commit=${review.sha}`);
  }

  // Reviewers never need to write; pin read-only regardless of config.toml. The sandbox doesn't
  // cover MCP servers or ChatGPT apps, so skip the user config (its servers and plugins) and apps.
  args.push(
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    "-c",
    'sandbox_mode="read-only"',
    "--ignore-user-config",
    "-c",
    "features.apps=false"
  );

  if (model) {
    args.push(`--model=${model}`);
  }
  if (reasoningEffort) {
    args.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
  }

  if (readStdin) {
    args.push("-");
  }
  return args;
}

export interface CodexOptions extends CodexArgsOptions {
  timeout?: number;
  cwd?: string;
  /** Aborting kills the Codex process (the MCP client cancelled the call). */
  signal?: AbortSignal;
}

export async function runCodex(prompt: string, options: CodexOptions = {}): Promise<CodexResult> {
  const { timeout = 20 * 60 * 1000, cwd, signal, ...argOptions } = options;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Codex call cancelled"));
      return;
    }

    const args = buildCodexArgs(argOptions, prompt.length > 0);

    const proc = spawn("codex", args, {
      cwd,
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    let killTimeoutId: NodeJS.Timeout | undefined;

    const stop = (reason: string) => {
      proc.kill("SIGTERM");
      killTimeoutId = setTimeout(() => proc.kill("SIGKILL"), 5000);
      reject(new Error(reason));
    };

    const timeoutId = setTimeout(() => stop(`Codex timed out after ${Math.round(timeout / 1000)}s`), timeout);

    const onAbort = () => {
      clearTimeout(timeoutId);
      stop("Codex call cancelled");
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const clearTimers = () => {
      clearTimeout(timeoutId);
      if (killTimeoutId) clearTimeout(killTimeoutId);
      signal?.removeEventListener("abort", onAbort);
    };

    proc.on("close", (code) => {
      clearTimers();

      const parsed = parseCodexOutput(stdout);

      if (parsed.error) {
        reject(new Error(`Codex error: ${parsed.error}`));
        return;
      }

      if (parsed.text !== null) {
        resolve({ text: parsed.text, usage: parsed.usage });
        return;
      }

      if (code !== 0) {
        reject(new Error(`Codex exited with code ${code}: ${stderr}`));
        return;
      }

      reject(new Error("No response received from Codex"));
    });

    proc.on("error", (err) => {
      clearTimers();
      reject(new Error(`Failed to spawn Codex CLI: ${err.message}. Install with: npm install -g @openai/codex`));
    });

    // Codex can exit before draining stdin; without this the EPIPE is unhandled
    // and takes the whole MCP server down.
    proc.stdin.on("error", () => {});

    if (prompt) proc.stdin.write(prompt);
    proc.stdin.end();
  });
}
