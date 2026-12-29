import { describe, expect, test } from "bun:test";
import { HttpGuard, isLoopbackHost } from "../src/network/HttpGuard.js";
import { safeMetadata } from "../src/scrub/SecretScrubber.js";
import { TOTPAuth, base32Encode } from "../src/TOTP.js";

describe("isLoopbackHost strict parsing", () => {
  test("accepts only true loopback hosts", () => {
    for (const host of ["127.0.0.1", "127.0.0.2", "127.255.255.254", "localhost", "LOCALHOST.", "::1", "[::1]"]) {
      expect(isLoopbackHost(host)).toBe(true);
    }
  });

  test("rejects prefixes, shorthand and spoofed hostnames", () => {
    for (const host of [
      "127.evil.example",
      "127.0.0.1.evil.example",
      "127.1",
      "127.0.0",
      "127.0.0.256",
      "127.0.0.1.1",
      "0x7f000001",
      "128.0.0.1",
      "localhost.evil.example",
    ]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });
});

describe("HttpGuard failed-auth budgets", () => {
  const token = "a-very-long-test-token";
  const makeGuard = () =>
    new HttpGuard({ serviceName: "test", tokenEnvVar: "T", token, env: {} });
  const wrong = (candidate: string, ua = "test-agent") =>
    new Request("http://127.0.0.1/api/status", {
      headers: { Authorization: `Bearer ${candidate}`, "User-Agent": ua },
    });

  test("rotating wrong tokens and user agents still hits the global 429", () => {
    const guard = makeGuard();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = guard.authorize(wrong(`wrong-token-${i}-xxxxxxxx`, `agent-${i}`));
      statuses.push(res?.status ?? 200);
    }
    // Ten distinct failures exhaust the sliding global budget; the next is locked.
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
  });

  test("the global lockout decays after the short cooldown", () => {
    const guard = makeGuard();
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      for (let i = 0; i < 10; i++) guard.authorize(wrong(`decay-wrong-${i}-xxxxxxxx`));
      expect(guard.authorize(wrong("decay-after-lock"))?.status).toBe(429);
      now += 6_000;
      const good = new Request("http://127.0.0.1/api/status", {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(guard.authorize(good)).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  test("a valid token before the global threshold succeeds and resets the budget", () => {
    const guard = makeGuard();
    expect(guard.authorize(wrong("wrong-token-one"))?.status).toBe(401);
    expect(guard.authorize(wrong("wrong-token-two"))?.status).toBe(401);
    const good = new Request("http://127.0.0.1/api/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(guard.authorize(good)).toBeNull();
    // The global counter reset, so a fresh set of ten failures is required again.
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push(guard.authorize(wrong(`fresh-wrong-${i}-xxxxxxxx`))?.status ?? 200);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
  });

  test("failure tracking stays bounded under many distinct credentials", () => {
    const guard = makeGuard();
    for (let i = 0; i < 600; i++) {
      guard.authorize(wrong(`rotated-${i}-xxxxxxxxxxxx`, `ua-${i}`));
    }
    const failures = (guard as unknown as { failures: Map<string, unknown> }).failures;
    expect(failures.size).toBeLessThanOrEqual(512);
  });
});

describe("safeMetadata bounds", () => {
  test("handles cyclic objects without throwing and marks the cycle", () => {
    const value: Record<string, unknown> = { name: "ok", secret: "token=abcdefgh12345678" };
    value.self = value;
    const safe = safeMetadata(value) as Record<string, unknown>;
    expect(safe.self).toBe("[CIRCULAR]");
    expect(safe.name).toBe("ok");
    expect(JSON.stringify(safe)).not.toContain("abcdefgh12345678");
  });

  test("bounds deep nesting, huge arrays and huge objects", () => {
    let deep: Record<string, unknown> = { leaf: "done" };
    for (let i = 0; i < 100; i++) deep = { next: deep };
    const deepSafe = safeMetadata(deep);
    expect(() => JSON.stringify(deepSafe)).not.toThrow();
    expect(JSON.stringify(deepSafe)).toContain("[MAX_DEPTH]");

    const hugeArray = safeMetadata(Array.from({ length: 5_000 }, (_, i) => i)) as unknown[];
    expect(hugeArray.length).toBeLessThanOrEqual(200);

    const hugeObject: Record<string, number> = {};
    for (let i = 0; i < 1_000; i++) hugeObject[`key${i}`] = i;
    const objectSafe = safeMetadata(hugeObject) as Record<string, unknown>;
    expect(objectSafe.__truncated__).toBe("[TRUNCATED]");
    expect(Object.keys(objectSafe).length).toBeLessThanOrEqual(201);
  });
});

describe("TOTP replay protection", () => {
  test("rejects reuse of the same code but accepts the next time step", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
    const totp = new TOTPAuth(secret, { window: 0 });
    const at = 1_700_000_000_000;
    const code = totp.generate(at);
    expect(totp.verify(code, at)).toBe(true);
    expect(totp.verify(code, at)).toBe(false);
    const nextCode = totp.generate(at + 30_000);
    expect(totp.verify(nextCode, at + 30_000)).toBe(true);
  });
});
