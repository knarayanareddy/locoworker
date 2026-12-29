import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@cowork/core";
import { extractToolCallName } from "../src/EvalRunner.js";

describe("EvalRunner event extraction", () => {
  test("reads the tool name from tool_call events", () => {
    const event: AgentEvent = {
      type: "tool_call",
      id: "call-1",
      name: "Read",
      input: { path: "README.md" },
    };
    expect(extractToolCallName(event)).toBe("Read");
  });

  test("returns null for non-tool events", () => {
    const event: AgentEvent = {
      type: "complete",
      text: "done",
      usage: { inputTokens: 1, outputTokens: 1 },
    };
    expect(extractToolCallName(event)).toBeNull();
  });
});
