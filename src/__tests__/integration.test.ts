import { describe, it, expect } from "vitest";
import { runCodex, buildPrompt } from "../codex.js";

/**
 * Integration tests that actually call the Codex CLI.
 * These tests verify the CLI interface hasn't changed.
 * Run with: npm run test:integration
 */

describe("Codex CLI Integration", () => {
  // Increase timeout for API calls
  const TIMEOUT = 60_000;

  describe("runCodex", () => {
    it(
      "should get a response for a simple prompt",
      async () => {
        const { text: result } = await runCodex("What is 2+2? Reply with just the number.");

        expect(result).toContain("4");
      },
      TIMEOUT
    );

    it(
      "should handle prompt with code",
      async () => {
        const prompt = buildPrompt(
          "What does this function return? Reply with just the value.",
          "function getValue() { return 42; }"
        );
        const { text: result } = await runCodex(prompt);

        expect(result).toContain("42");
      },
      TIMEOUT
    );

    it(
      "should return error for invalid model",
      async () => {
        await expect(
          runCodex("Hello", { model: "invalid-model-that-does-not-exist-xyz" })
        ).rejects.toThrow(/Codex error/);
      },
      TIMEOUT
    );

    it(
      "should handle multi-line response",
      async () => {
        const prompt = "List the numbers 1, 2, 3 on separate lines. Nothing else.";
        const { text: result } = await runCodex(prompt);

        expect(result).toMatch(/1/);
        expect(result).toMatch(/2/);
        expect(result).toMatch(/3/);
      },
      TIMEOUT
    );

    it(
      "should handle code review request",
      async () => {
        const prompt = buildPrompt(
          "Review this code briefly. What could go wrong?",
          "function divide(a, b) { return a / b; }"
        );
        const { text: result } = await runCodex(prompt);

        // Should get a non-empty response (not testing Codex's reasoning, just CLI interface)
        expect(result.length).toBeGreaterThan(0);
      },
      TIMEOUT
    );

    it(
      "should handle context parameter",
      async () => {
        const prompt = buildPrompt(
          "What language is this code written in? Reply with just the language name.",
          "fn main() { println!(\"Hello\"); }",
          "This is a systems programming language known for memory safety."
        );
        const { text: result } = await runCodex(prompt);

        expect(result.toLowerCase()).toContain("rust");
      },
      TIMEOUT
    );
  });

  describe("CLI output format", () => {
    it(
      "should parse thread.started event",
      async () => {
        // This test verifies the CLI still outputs thread.started
        // If this fails, the output format may have changed
        const { text: result } = await runCodex("Say hi");
        expect(result).toBeTruthy();
      },
      TIMEOUT
    );
  });
});
