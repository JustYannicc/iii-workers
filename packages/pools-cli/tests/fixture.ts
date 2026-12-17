import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { onTestFinished } from "vitest";

import type { Terminal } from "../src/cli.ts";

const origin = "https://example.com";
export const fixture = () => {
  const home = mkdtempSync(path.join(tmpdir(), "pools-"));
  onTestFinished(() => {
    rmSync(home, { recursive: true, force: true });
  });
  const output: string[] = [];
  const notes: string[] = [];
  const replies: Response[] = [];
  const requests: Request[] = [];
  const delays: number[] = [];
  const session = randomUUID();
  const modelKey = randomUUID();
  const deviceCode = randomUUID();
  const start = {
    deviceCode,
    userCode: "ABCD-EFGH",
    expiresIn: 300,
    interval: 2,
    verificationUri: "https://example.org/device?mode=code",
  };
  const grant = { session, expiresAt: 1_000_000 };
  let saved: string | null = null;
  let now = 0;
  const rt: Terminal = {
    home,
    node: "/opt/Node Runtime/node",
    script: "/opt/app/pools.cjs",
    env: {},
    openBrowser: () => {
      throw new Error("unexpected browser");
    },
    tty: false,
    stderrTTY: true,
    vault: {
      getPassword: async () => await Effect.runPromise(Effect.succeed(saved)),
      setPassword: async (value) => {
        saved = await Effect.runPromise(Effect.succeed(value));
      },
      deleteCredential: async () => {
        saved = null;
        return await Effect.runPromise(Effect.succeed(true));
      },
    },
    now: () => now,
    pause: async (ms) => {
      delays.push(ms);
      now += await Effect.runPromise(Effect.succeed(ms));
    },
    request: async (url, options) => {
      requests.push(new Request(url, options));
      const response = replies.shift();
      return response
        ? await Promise.resolve(response)
        : await Promise.reject(new Error(session));
    },
    tell: (text) => {
      notes.push(text);
    },
    writeKey: (value) => {
      output.push(value);
    },
  };
  const signed = async () => {
    await rt.vault.setPassword(JSON.stringify({ origin, ...grant }));
  };
  const issued = () => Response.json({ key: modelKey, expiresAt: 895_000 });
  return {
    rt,
    home,
    session,
    modelKey,
    deviceCode,
    start,
    grant,
    notes,
    output,
    replies,
    requests,
    delays,
    signed,
    issued,
  };
};
