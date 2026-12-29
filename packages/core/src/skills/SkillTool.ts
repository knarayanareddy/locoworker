// packages/core/src/skills/SkillTool.ts

import { spawn } from "node:child_process";
import { filterEnv } from "@cowork/security/env";
import type { ToolDefinition, ExecutionContext } from "../Tool.js";
import { PermissionLevel } from "../permissions/index.js";
import type { SkillRegistry } from "./SkillRegistry.js";

const MAX_COMMAND_LENGTH = 8_000;
const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_DISPLAY_CHARS = 8_000;

/** Single-quote a value for bash so parameters cannot add commands or expand. */
function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function makeSkillTool(registry: SkillRegistry): ToolDefinition {
  return {
    name: "skill",
    description:
      "Execute a named skill from the project's .cowork/skills/ directory. " +
      "Use skill_list to discover available skills first. Shell skills are " +
      "project-provided commands: they require elevated permission and explicit approval.",
    permissionLevel: PermissionLevel.ELEVATED,
    requiresApproval: true,
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Name of the skill to execute.",
        },
        params: {
          type: "object",
          description: "Key/value parameters to interpolate into the skill.",
          additionalProperties: { type: "string" },
        },
      },
      required: ["name"],
    },
    async execute(input: { name: string; params?: Record<string, string> }, ctx: ExecutionContext) {
      const skill = registry.get(input.name);
      if (!skill) {
        return {
          content: `Skill "${input.name}" not found. Available: ${registry.list().map((s) => s.name).join(", ") || "none"}`,
          isError: true,
        };
      }

      if (skill.kind === "prompt") {
        // Interpolate params into the prompt text
        let text = skill.prompt ?? "";
        for (const [k, v] of Object.entries(input.params ?? {})) {
          if (typeof v !== "string" || v.includes("\0") || v.length > 4_000) {
            return { content: `Invalid value for parameter "${k}".`, isError: true };
          }
          text = text.replaceAll(`{{${k}}}`, v);
        }
        return { content: text, isError: false };
      }

      if (skill.kind === "shell") {
        let cmd = skill.command ?? "";
        for (const [k, v] of Object.entries(input.params ?? {})) {
          if (typeof v !== "string" || v.includes("\0") || v.length > 1_000) {
            return { content: `Invalid value for parameter "${k}".`, isError: true };
          }
          // Quote parameter values so shell metacharacters stay literal.
          cmd = cmd.replaceAll(`{{${k}}}`, quoteShellArg(v));
        }
        if (!cmd.trim()) {
          return { content: `Skill "${input.name}" has an empty command.`, isError: true };
        }
        if (cmd.length > MAX_COMMAND_LENGTH) {
          return { content: `Skill command exceeds ${MAX_COMMAND_LENGTH} characters.`, isError: true };
        }

        return await new Promise<{ content: string; isError: boolean }>((resolve) => {
          let settled = false;
          const finish = (result: { content: string; isError: boolean }) => {
            if (settled) return;
            settled = true;
            resolve(result);
          };

          // Project-provided shell commands must never inherit credentials.
          const proc = spawn("/bin/bash", ["-c", cmd], {
            cwd: ctx.workingDirectory,
            env: filterEnv(process.env),
            timeout: 30_000,
            stdio: "pipe",
          });

          let stdout = "";
          let stderr = "";
          let bytes = 0;
          let truncated = false;
          const append = (chunk: Buffer, target: "stdout" | "stderr") => {
            if (truncated) return;
            bytes += chunk.length;
            if (bytes > MAX_OUTPUT_BYTES) {
              truncated = true;
              return;
            }
            if (target === "stdout") stdout += chunk.toString("utf8");
            else stderr += chunk.toString("utf8");
          };

          proc.stdout?.on("data", (d: Buffer) => append(d, "stdout"));
          proc.stderr?.on("data", (d: Buffer) => append(d, "stderr"));
          proc.on("close", (code) => {
            const joined = [stdout, stderr].filter(Boolean).join("\n");
            const output = joined.slice(0, MAX_DISPLAY_CHARS) +
              (truncated || joined.length > MAX_DISPLAY_CHARS ? "\n[output truncated]" : "");
            finish({ content: output || `Exit code ${code}`, isError: code !== 0 });
          });
          proc.on("error", (err) => {
            finish({ content: err.message, isError: true });
          });
        });
      }

      return { content: `Unknown skill kind: ${skill.kind}`, isError: true };
    },
  };
}

export function makeSkillListTool(registry: SkillRegistry): ToolDefinition {
  return {
    name: "skill_list",
    description: "List all available skills in the project's .cowork/skills/ directory.",
    permissionLevel: PermissionLevel.READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
    async execute(_input, _ctx) {
      const skills = registry.list();
      if (skills.length === 0) {
        return {
          content: "No skills found. Add JSON skill files to .cowork/skills/ to create skills.",
          isError: false,
        };
      }
      const lines = skills.map(
        (s) => `• ${s.name} [${s.kind}]: ${s.description}`
      );
      return { content: lines.join("\n"), isError: false };
    },
  };
}
