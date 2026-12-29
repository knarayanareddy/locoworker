import { describe, expect, test } from "bun:test";
import { makeSkillTool } from "../src/skills/SkillTool.js";
import { SkillRegistry } from "../src/skills/SkillRegistry.js";
import { PermissionLevel } from "../src/permissions/PermissionLevel.js";

describe("SkillTool hardening", () => {
  test("requires approval and elevated permission", () => {
    const tool = makeSkillTool(new SkillRegistry(process.cwd()));
    expect(tool.requiresApproval).toBe(true);
    expect(tool.permissionLevel).toBe(PermissionLevel.ELEVATED);
  });

  test("prompt skills still interpolate parameters", async () => {
    const registry = new SkillRegistry(process.cwd());
    registry.register({
      name: "explain",
      description: "Explain a file",
      kind: "prompt",
      prompt: "Explain {{target}}",
    });
    const tool = makeSkillTool(registry);
    const result = await tool.execute(
      { name: "explain", params: { target: "README.md" } },
      { workingDirectory: process.cwd(), permissionLevel: PermissionLevel.ELEVATED },
    );
    expect(result).toEqual({ content: "Explain README.md", isError: false });
  });

  test("shell skills do not inherit credential environment variables", async () => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-test-should-not-leak";
    try {
      const registry = new SkillRegistry(process.cwd());
      registry.register({
        name: "envcheck",
        description: "Print a credential var if inherited",
        kind: "shell",
        command: "printf '%s' \"${OPENAI_API_KEY:-missing}\"",
      });
      const tool = makeSkillTool(registry);
      const result = await tool.execute(
        { name: "envcheck" },
        { workingDirectory: process.cwd(), permissionLevel: PermissionLevel.ELEVATED },
      );
      expect(result.isError).toBe(false);
      expect(result.content).toBe("missing");
      expect(result.content).not.toContain("sk-test-should-not-leak");
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });

  test("shell parameters cannot inject commands", async () => {
    const registry = new SkillRegistry(process.cwd());
    registry.register({
      name: "echo",
      description: "Echo parameter",
      kind: "shell",
      command: "printf '%s' {{value}}",
    });
    const tool = makeSkillTool(registry);
    const ctx = { workingDirectory: process.cwd(), permissionLevel: PermissionLevel.ELEVATED };
    const result = await tool.execute(
      { name: "echo", params: { value: "$(printf INJECTED); 'quoted'" } },
      ctx,
    );
    expect(result.isError).toBe(false);
    expect(result.content).toBe("$(printf INJECTED); 'quoted'");
    expect(result.content).not.toContain("INJECTED\n");
  });

  test("rejects NUL bytes and oversized parameters", async () => {
    const registry = new SkillRegistry(process.cwd());
    registry.register({
      name: "shell",
      description: "Echo parameter",
      kind: "shell",
      command: "printf '%s' '{{value}}'",
    });
    const tool = makeSkillTool(registry);
    const ctx = { workingDirectory: process.cwd(), permissionLevel: PermissionLevel.ELEVATED };
    const nul = await tool.execute({ name: "shell", params: { value: "a\0b" } }, ctx);
    expect(nul.isError).toBe(true);
    const long = await tool.execute({ name: "shell", params: { value: "x".repeat(1_001) } }, ctx);
    expect(long.isError).toBe(true);
  });
});
