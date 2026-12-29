// Conversations through the real managed handover, team door, router and
// selector. The accounts, balances, clock and provider answers are made up.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Layer, Redacted } from "effect";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { onTestFinished } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { notFound } from "../src/team/runtime.ts";
import { teamDoor } from "../src/team/transport.ts";
import { route, sonnet } from "./claude-routes.ts";
import { fixture as gateway } from "./managed-fixture.ts";
import { replayStore } from "./routing-shadow.ts";

const start = 1_800_000_000_000;
const minute = 60_000;
// Each limit in basis points, one turn's reservation and what it then uses.
const limit = 10_000;
export const reserved = 100;
const used = 20;
export const pinMs = 5 * minute;
// Anthropic's default cache lifetime, from the start of the last request.
const cacheMs = 5 * minute;
export const codexModel = "codex-model";

export interface Conversation {
  readonly name: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly metadata?: { readonly user_id: string };
  readonly codexKey?: string;
  readonly caller?: string;
}

// The headers Claude Code 2.1.357 sends with every model request, as its
// gateway guide documents them. A resumed session keeps its session ID.
export const claudeCode = (
  name: string,
  {
    agent,
    session = name,
    metadata = false,
  }: { agent?: string; session?: string; metadata?: boolean } = {}
): Conversation => ({
  name,
  ...(metadata && {
    metadata: { user_id: JSON.stringify({ session_id: session }) },
  }),
  headers: {
    "x-claude-code-session-id": session,
    ...(agent !== undefined && { "x-claude-code-agent-id": agent }),
  },
});

// The sidecar reuses an account's reading until it reaches this age.
export const reuseMs = 45_000;

export const pool = async (size: number, maxStreams = 4) => {
  let now = start;
  const accounts = Array.from({ length: size }, (_, i) => `account-${i}`);
  const spent = new Map<string, number>();
  const off = new Set<string>();
  const answers = new Map<string, () => Response>();
  const turns: { name: string; account: string; warm: boolean }[] = [];
  const bodies: string[] = [];
  const cache = new Map<string, number>();
  let gate:
    | { left: number; arrived: () => void; released: Promise<undefined> }
    | undefined;
  const observed = new Map<string, { at: number; spent: number }>();
  const observe = (account: string) => {
    const last = observed.get(account);
    if (last && now - last.at < reuseMs) {
      return last;
    }
    const next = { at: now, spent: spent.get(account) ?? 0 };
    observed.set(account, next);
    return next;
  };
  const reading = (row: Route): Route => ({
    ...row,
    aliases: [],
    connected: !off.has(row.account),
    healthy: !off.has(row.account),
    observedAt: observe(row.account).at,
    maxStreams,
    windows: row.windows.map((w) => ({
      ...w,
      limit,
      remaining: Math.max(0, limit - observe(row.account).spent),
      observedAt: observe(row.account).at,
      resetAt: start + 60 * minute,
    })),
  });
  const options = {
    pool: "conversations",
    generation: 1,
    check: Effect.void,
    key: Redacted.make(randomUUID()),
    maxQueue: 128,
    maxWaitMs: 5000,
    pinMs,
    maxAgeMs: 2 * minute,
    inventory: Effect.sync(() =>
      accounts.flatMap((account) => [
        reading(route(sonnet, account, [])),
        reading({ ...route(codexModel, account, []), provider: "codex" }),
      ])
    ),
  };
  const live = await Effect.runPromise(Clock.Clock);
  const environment = Layer.merge(
    sqlLayer({ dialect: "postgres" }).pipe(Layer.provide(testLayer())),
    Layer.succeed(Clock.Clock, {
      currentTimeMillisUnsafe: () => now,
      currentTimeMillis: Effect.sync(() => now),
      currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
      currentTimeNanos: live.currentTimeNanos,
      monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: live.monotonicTimeNanos,
      sleep: (duration) => live.sleep(duration),
    })
  );
  const store = replayStore(options);
  const door = teamDoor({
    authorize: authorization({
      fresh: () => true,
      access: {
        verify: async (caller) =>
          await Promise.resolve({
            caller,
            credential: caller,
            team: "team",
            maxConcurrent: 64,
            admin: false,
            expiresAt: start + 60 * minute,
            entitlements: [],
          }),
      },
      restored: Effect.succeed(true),
      check: Effect.void,
      router: routerWithStore(options, store),
      outbox: {
        begin: () => Effect.succeed(undefined),
        finish: () => Effect.succeed(undefined),
        refuse: () => Effect.void,
      },
      proxy: {
        dispatch: async ({ account }, _path, body) => {
          const text = Buffer.from(body).toString();
          bodies.push(text);
          if (gate && gate.left > 0) {
            const { arrived, released } = gate;
            gate.left -= 1;
            if (gate.left === 0) {
              arrived();
            }
            await released;
          }
          const refusal = answers.get(account);
          if (refusal) {
            return refusal();
          }
          const name = /turn of (?<name>[\w-]+)/u.exec(text)?.groups?.name;
          const key = JSON.stringify([name, account]);
          turns.push({
            name: name ?? "",
            account,
            warm: (cache.get(key) ?? 0) > now,
          });
          cache.set(key, now + cacheMs);
          spent.set(account, (spent.get(account) ?? 0) + used);
          return Response.json({
            content: [{ type: "text", text: "ok" }],
            usage: { input_tokens: 2, output_tokens: 1 },
          });
        },
      },
      reserve: { tokens: 10, micros: 10, basisPoints: reserved },
      fault: (phase) => Effect.die(new Error(phase)),
      stopped: () => false,
      run: async (task, signal) =>
        await Effect.runPromise(task.pipe(Effect.provide(environment)), {
          signal,
        }),
    }),
    access: notFound,
    console: notFound,
    health: async () => await Promise.resolve(true),
    totalMs: minute,
  });
  onTestFinished(door.close);
  const { get } = await gateway(door.server);

  // One turn on its own connection, as a resumed client would open.
  const turn = async (conversation: Conversation) => {
    const { name, headers, metadata, codexKey, caller } = conversation;
    const content = `turn of ${name}`;
    const codex = codexKey !== undefined;
    const response = await get(
      codex ? "/v1/responses" : "/v1/messages?beta=true",
      {
        method: "POST",
        headers: {
          ...headers,
          authorization: `Bearer ${caller ?? "person"}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(
          codex
            ? { model: codexModel, input: content, prompt_cache_key: codexKey }
            : {
                model: sonnet,
                max_tokens: 16,
                metadata,
                messages: [{ role: "user", content }],
              }
        ),
      }
    );
    await response.arrayBuffer();
    return response.status;
  };
  // Turns one after another, two seconds apart, repeated in rounds.
  const play = async (conversations: readonly Conversation[], rounds = 1) =>
    await Effect.runPromise(
      Effect.forEach(
        Array.from({ length: rounds }, () => conversations).flat(),
        (conversation) =>
          Effect.promise(async () => {
            const status = await turn(conversation);
            now += 2000;
            return status;
          })
      )
    );
  return {
    play,
    spent,
    off,
    answers,
    turns,
    bodies,
    turn,
    pass: (ms: number) => {
      now += ms;
    },
    // Hold the next sends open so that they overlap.
    hold: (count: number) => {
      const arrived = Promise.withResolvers<undefined>();
      const released = Promise.withResolvers<undefined>();
      gate = {
        left: count,
        arrived: () => {
          arrived.resolve(undefined);
        },
        released: released.promise,
      };
      return {
        arrived: arrived.promise,
        release: () => {
          released.resolve(undefined);
        },
      };
    },
    route: (name: string) =>
      turns.flatMap((t) => (t.name === name ? [t.account] : [])),
    state: async () => await Effect.runPromise(store.current),
  };
};
