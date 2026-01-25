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

/**
 * Build the command args for codex exec
 */
export function buildCodexArgs(model?: string): string[] {
  const args = ["exec", "--json", "--skip-git-repo-check"];
  if (model) {
    args.push("-m", model);
  }
  args.push("-");
  return args;
}

export interface CodexOptions {
  model?: string;
  timeout?: number;
}

/**
 * Run Codex CLI with the given prompt
 */
export async function runCodex(prompt: string, options: CodexOptions = {}): Promise<string> {
  const { model, timeout = 10 * 60 * 1000 } = options;

  return new Promise((resolve, reject) => {
    const args = buildCodexArgs(model);

    const proc = spawn("codex", args, {
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: true,
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    const timeoutId = setTimeout(() => {
      proc.kill();
      reject(new Error("Codex timed out after 10 minutes"));
    }, timeout);

    proc.on("close", (code) => {
      clearTimeout(timeoutId);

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
      clearTimeout(timeoutId);
      reject(new Error(`Failed to spawn Codex CLI: ${err.message}. Install with: npm install -g @openai/codex`));
    });

    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}
