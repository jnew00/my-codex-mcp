import { spawn } from "child_process";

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

export interface ParsedResponse {
  text: string | null;
  error: string | null;
  threadId: string | null;
  events: CodexEvent[];
}

/**
 * Parse JSONL output from Codex CLI
 */
export function parseCodexOutput(stdout: string): ParsedResponse {
  const lines = stdout.trim().split("\n");
  const events: CodexEvent[] = [];
  let responseText: string | null = null;
  let errorMessage: string | null = null;
  let threadId: string | null = null;

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event: CodexEvent = JSON.parse(line);
      events.push(event);

      if (event.type === "thread.started" && event.thread_id) {
        threadId = event.thread_id;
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

  return { text: responseText, error: errorMessage, threadId, events };
}

/**
 * Build the prompt string from components
 */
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

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh";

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

/**
 * Build the command args for codex exec (or codex exec review)
 */
export function buildCodexArgs(options: CodexArgsOptions = {}, readStdin = true): string[] {
  const { model, reasoningEffort, review } = options;
  const args = ["exec"];

  if (review) {
    args.push("review");
    if (review.kind === "uncommitted") args.push("--uncommitted");
    if (review.kind === "base") args.push(`--base=${review.branch}`);
    if (review.kind === "commit") args.push(`--commit=${review.sha}`);
  }

  // Reviewers never need to write; pin read-only regardless of config.toml.
  args.push("--json", "--skip-git-repo-check", "--ephemeral", "-c", 'sandbox_mode="read-only"');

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
}

/**
 * Run Codex CLI with the given prompt
 */
export async function runCodex(prompt: string, options: CodexOptions = {}): Promise<string> {
  const { timeout = 20 * 60 * 1000, cwd, ...argOptions } = options;

  return new Promise((resolve, reject) => {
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

    const timeoutId = setTimeout(() => {
      proc.kill("SIGTERM");
      killTimeoutId = setTimeout(() => proc.kill("SIGKILL"), 5000);
      reject(new Error(`Codex timed out after ${Math.round(timeout / 1000)}s`));
    }, timeout);

    const clearTimers = () => {
      clearTimeout(timeoutId);
      if (killTimeoutId) clearTimeout(killTimeoutId);
    };

    proc.on("close", (code) => {
      clearTimers();

      const parsed = parseCodexOutput(stdout);

      if (parsed.error) {
        reject(new Error(`Codex error: ${parsed.error}`));
        return;
      }

      if (parsed.text !== null) {
        resolve(parsed.text);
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
