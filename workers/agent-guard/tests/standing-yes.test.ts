import assert from "node:assert/strict";

import { Effect, Layer, Ref, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { preCall } from "../src/contracts.ts";
import { keyOf } from "../src/decide.ts";
import type { Choice, Registry } from "../src/decide.ts";
import { PAGE_SESSION } from "../src/gate.ts";
import { preCallLive } from "../src/guard.ts";
import { settings } from "../src/settings.ts";
import { gateWorker, standingGate, workersList } from "./gate-hook.ts";

const CLICK = "browser::act";

interface Grant {
  readonly function_id: string;
  readonly namespace?: string | null;
}

interface Gate {
  /** What the gate's probe answers for the call. */
  readonly verdict: "allow" | "needs_approval" | "deny";
  /** What the person approved for good, by session; undefined: the gate does not answer. */
  readonly granted?: Readonly<Record<string, readonly Grant[]>>;
  readonly alwaysAsk?: readonly string[];
}

/** approval-gate 1.2 as the guard asks it: its entry, its probe and a session's settings. */
const gateOf = ({ alwaysAsk = [CLICK], granted, verdict }: Gate) =>
  [
    implement(
      defineFunction({
        description: "Stand-in for approval-gate::configuration-id.",
        id: "approval-gate::configuration-id",
        input: Schema.Struct({}),
        output: Schema.Struct({ id: Schema.String }),
      }),
      () => Effect.succeed({ id: "default-approval-gate" })
    ),
    implement(
      defineFunction({
        description: "Stand-in for configuration::get.",
        id: "configuration::get",
        input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
        output: Schema.Struct({ value: Schema.Json }),
      }),
      () => Effect.succeed({ value: { always_ask: alwaysAsk, never: [] } })
    ),
    implement(
      defineFunction({
        description: "Stand-in for approval::evaluate.",
        id: "approval::evaluate",
        input: Schema.Struct({
          function_id: Schema.String,
          session_id: Schema.String,
        }),
        output: Schema.Struct({
          verdict: Schema.Literals(["allow", "needs_approval", "deny"]),
        }),
      }),
      () => Effect.succeed({ verdict })
    ),
    implement(
      defineFunction({
        description: "Stand-in for approval::get-settings.",
        id: "approval::get-settings",
        input: Schema.Struct({ session_id: Schema.String }),
        output: Schema.Struct({
          settings: Schema.Struct({
            approved_always: Schema.Array(
              Schema.Struct({
                function_id: Schema.String,
                granted_at: Schema.Int,
                granted_by: Schema.String,
                namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
              })
            ),
            mode: Schema.String,
          }),
          source: Schema.String,
        }),
      }),
      ({ session_id }) =>
        granted === undefined
          ? Effect.die(new Error("the gate does not answer"))
          : Effect.succeed({
              settings: {
                approved_always: (granted[session_id] ?? []).map((grant) => ({
                  ...grant,
                  granted_at: 1,
                  granted_by: "user",
                })),
                mode: "full",
              },
              source: "stored",
            })
    ),
  ] as const;

interface Chat {
  readonly session_id?: string;
}
const IN_CHAT: Chat = { session_id: "s-1" };

/** One click by an agent in a session, or in none, a function the deployment classified `asks`. */
const click = async (gate: Gate, chat: Chat = IN_CHAT) => {
  const registry = Ref.makeUnsafe<Registry | undefined>(
    new Map([
      [
        keyOf("default", CLICK),
        {
          description: "Click.",
          function_id: CLICK,
          marks: { calledBy: false, onBehalf: undefined, readOnly: false },
          namespace: "default",
          version: "1.0.0",
          worker: "browser",
        },
      ],
    ])
  );
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const worker = serve(
    preCallLive(registry, classes),
    standingGate(),
    workersList([gateWorker()]),
    ...gateOf(gate)
  ).pipe(
    Layer.provide(
      settings.of({
        changesNeedGate: false,
        asks: [CLICK],
        deny: [],
        mode: "default_deny",
        ownSessionReads: [],
        rateLimits: [],
        readOnlyOnly: [],
        reads: [],
        reviewedWorkers: [],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
        trustedMcpServers: [],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const input = {
    call: {
      arguments: {},
      function_id: CLICK,
      implicit_namespace: "default",
    },
    point: "pre_call",
    ...chat,
  };
  const { decision } = await Effect.runPromise(
    call(preCall, input).pipe(Effect.provide(worker))
  );
  return decision;
};

test("a call the gate would hold goes on to it", async () => {
  assert.equal(await click({ verdict: "needs_approval" }), "continue");
});

test("a call goes on once the person approved that function for this chat", async () => {
  const grants: Grant[] = [
    { function_id: CLICK },
    { function_id: CLICK, namespace: null },
    { function_id: CLICK, namespace: "default" },
  ];
  const decisions = await Promise.all(
    grants.map(
      async (grant) =>
        await click({ granted: { "s-1": [grant] }, verdict: "allow" })
    )
  );
  assert.deepEqual(decisions, ["continue", "continue", "continue"]);
});

test("a yes for the page's own session lets no call go on", async () => {
  const gate: Gate = {
    granted: { [PAGE_SESSION]: [{ function_id: CLICK }] },
    verdict: "allow",
  };
  assert.deepEqual(
    await Promise.all([
      click(gate, { session_id: PAGE_SESSION }),
      click(gate, {}),
    ]),
    ["deny", "deny"]
  );
});

test("an allow without the person's own yes for exactly this is refused", async () => {
  const refused = {
    "a pattern, which the gate takes literally": {
      granted: { "s-1": [{ function_id: "browser::*" }] },
      verdict: "allow",
    },
    "another chat's yes": {
      granted: { "s-2": [{ function_id: CLICK }] },
      verdict: "allow",
    },
    "another function's yes": {
      granted: { "s-1": [{ function_id: "browser::navigate" }] },
      verdict: "allow",
    },
    "another namespace's yes": {
      granted: { "s-1": [{ function_id: CLICK, namespace: "laptop" }] },
      verdict: "allow",
    },
    "no yes at all": { granted: {}, verdict: "allow" },
    "no answer about the chat": { verdict: "allow" },
    "not in the gate's always_ask": {
      alwaysAsk: [],
      granted: { "s-1": [{ function_id: CLICK }] },
      verdict: "allow",
    },
    "the gate denies it": {
      granted: { "s-1": [{ function_id: CLICK }] },
      verdict: "deny",
    },
  } satisfies Record<string, Gate>;
  const decisions = await Promise.all(
    Object.entries<Gate>(refused).map(
      async ([why, gate]) => `${why}: ${await click(gate)}`
    )
  );
  assert.deepEqual(
    decisions,
    Object.keys(refused).map((why) => `${why}: deny`)
  );
});
