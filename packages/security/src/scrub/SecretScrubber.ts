/**
 * Scrubs known secret patterns from strings before logging/telemetry.
 *
 * Patterns are ordered most-specific first. `g` flags are required: these
 * regexes are reused across calls, so a stateful lastIndex would otherwise
 * make redaction intermittent.
 */
type Replacement = string | ((match: string) => string);

const SECRET_PATTERNS: Array<[RegExp, Replacement]> = [
  // Private key blocks (multiline) — must run before single-line patterns.
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g, "[PRIVATE_KEY]"],
  // Provider keys. Modern Anthropic keys are sk-ant-api03-… (contains '-').
  [/sk-ant-[A-Za-z0-9_\-]{16,}/g, "[ANTHROPIC_KEY]"],
  [/sk-proj-[A-Za-z0-9_\-]{16,}/g, "[OPENAI_KEY]"],
  [/sk-or-v1-[A-Za-z0-9]{16,}/g, "[OPENROUTER_KEY]"],
  [/sk-[A-Za-z0-9]{20,}/g, "[API_KEY]"],
  // Other well-known token formats.
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, "[GITHUB_TOKEN]"],
  [/github_pat_[A-Za-z0-9_]{20,}/g, "[GITHUB_TOKEN]"],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, "[SLACK_TOKEN]"],
  [/AIza[A-Za-z0-9_\-]{30,}/g, "[GOOGLE_KEY]"],
  [/AKIA[A-Z0-9]{16}/g, "[AWS_KEY]"],
  [/eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/g, "[JWT]"],
  // Bearer tokens and generic key=value assignments.
  [/Bearer\s+[A-Za-z0-9\-_.]{16,}/gi, "Bearer [TOKEN]"],
  [/(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|credential)\s*[:=]\s*['"]?[^\s'"]{8,}['"]?/gi, "[SECRET]"],
  // AWS secret access keys are 40 base64-ish chars and are not AKIA-prefixed.
  [/(?<![A-Za-z0-9/+=])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g, "[AWS_SECRET]"],
  // Normalize home directories (privacy, not credentials).
  [/\/Users\/[^/\s]+/g, "/Users/[USER]"],
  [/\/home\/[^/\s]+/g, "/home/[USER]"],
];

export function scrubSecrets(input: string): string {
  let result = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (typeof replacement === "string") {
      result = result.replace(pattern, replacement);
    } else {
      result = result.replace(pattern, (match) => replacement(match));
    }
  }
  return result;
}

const MAX_METADATA_DEPTH = 16;
const MAX_METADATA_NODES = 1_000;
const MAX_METADATA_KEYS = 200;

interface MetadataBudget {
  nodes: number;
  seen: WeakSet<object>;
}

function safeMetadataValue(obj: unknown, budget: MetadataBudget, depth: number): unknown {
  if (typeof obj === "string") return scrubSecrets(obj);
  if (obj === null || typeof obj !== "object") return obj;
  if (depth > MAX_METADATA_DEPTH) return "[MAX_DEPTH]";
  if (budget.nodes >= MAX_METADATA_NODES) return "[TRUNCATED]";
  budget.nodes += 1;

  if (budget.seen.has(obj)) return "[CIRCULAR]";
  budget.seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj.slice(0, MAX_METADATA_KEYS).map((item) => safeMetadataValue(item, budget, depth + 1));
    }
    const safe: Record<string, unknown> = {};
    const entries = Object.entries(obj as Record<string, unknown>);
    for (const [k, v] of entries.slice(0, MAX_METADATA_KEYS)) {
      const sensitive = /^(?:password|passwd|secret|token|api[_-]?key|authorization|credential)/i.test(k);
      const key = sensitive ? `[${k.toUpperCase()}_REDACTED]` : k;
      safe[key] = sensitive ? "[REDACTED]" : safeMetadataValue(v, budget, depth + 1);
    }
    if (entries.length > MAX_METADATA_KEYS) safe.__truncated__ = "[TRUNCATED]";
    return safe;
  } finally {
    budget.seen.delete(obj);
  }
}

/**
 * Build a "safe" metadata object for logging by scrubbing all string values,
 * including values inside arrays and keys that themselves look sensitive.
 * Cyclic, deeply nested and oversized structures are bounded.
 */
export function safeMetadata(obj: unknown): unknown {
  return safeMetadataValue(obj, { nodes: 0, seen: new WeakSet<object>() }, 0);
}
