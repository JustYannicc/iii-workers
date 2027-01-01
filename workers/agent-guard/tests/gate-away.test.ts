import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Ref, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { preCall, status } from "../src/contracts.ts";
import { keyOf } from "../src/decide.ts";
import type { Choice, Registered, Registry } from "../src/decide.ts";
import { GATE_AWAY, preCallLive, statusLive } from "../src/guard.ts";
import { settings } from "../src/settings.ts";
import {
  gateWorker,
  harnessWorker,
  hookOf,
  hooksList,
  hooksOf,
  MINUTE,
  slowHooksList,
  workersList,
} from "./gate-hook.ts";
import type { Hook, Hooks } from "./gate-hook.ts";

const fn = (
  function_id: string,
  worker: string,
  marks: Registered["marks"]
): readonly [string, Registered] => [
  keyOf("default", function_id),
  {
    description: function_id,
    function_id,
    marks,
    namespace: "default",
    version: "1.0.0",
    worker,
  },
];

/**
 * A reviewed worker's read, change and send, a change of its own without a mark, which the deployment
 * lets run by naming it in `reads`, and three stock functions the deployment sorted.
 */
const FUNCTIONS: Registry = new Map([
  fn("tasks::list", "tasks", {
    calledBy: false,
    onBehalf: undefined,
    readOnly: true,
  }),
  fn("tasks::add", "tasks", {
    calledBy: false,
    onBehalf: "nobody_else",
    readOnly: false,
  }),
  fn("tasks::share", "tasks", {
    calledBy: false,
    onBehalf: "sends",
    readOnly: false,
  }),
  fn("tasks::draft", "tasks", {
    calledBy: false,
    onBehalf: undefined,
    readOnly: false,
  }),
  fn("tasks::purge", "tasks", {
    calledBy: false,
    onBehalf: "deletes_for_good",
    readOnly: false,
  }),
  fn("tasks::sweep", "tasks", {
    calledBy: true,
    onBehalf: "deletes_for_good",
    readOnly: false,
  }),
  fn("stock::read", "stock", {
    calledBy: false,
    onBehalf: undefined,
    readOnly: false,
  }),
  fn("stock::ask", "stock", {
    calledBy: false,
    onBehalf: undefined,
    readOnly: false,
  }),
  fn("stock::unsorted", "stock", {
    calledBy: false,
    onBehalf: undefined,
    readOnly: false,
  }),
]);

/** approval-gate's answers, which stay the same: it would hold what asks. */
const GATE_ANSWERS = [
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
    () =>
      Effect.succeed({
        value: {
          always_ask: ["tasks::share", "tasks::purge", "stock::ask"],
          never: [],
        },
      })
  ),
  implement(
    defineFunction({
      description: "Stand-in for approval::evaluate.",
      id: "approval::evaluate",
      input: Schema.Struct({
        function_id: Schema.String,
        session_id: Schema.String,
      }),
      output: Schema.Struct({ verdict: Schema.Literal("needs_approval") }),
    }),
    () => Effect.succeed({ verdict: "needs_approval" as const })
  ),
] as const;

interface Deployment {
  readonly changesNeedGate: boolean;
  readonly mode?: "list" | "default_deny";
  /** How long ago the gate connected; `undefined`: it is not connected. */
  readonly connected?: number | undefined;
  /** How long ago the harness connected. */
  readonly harness?: number;
  readonly list?: ReturnType<typeof hooksList>;
  /** Where the guard runs. */
  readonly namespace?: string;
  /** Who else is connected. */
  readonly others?: Parameters<typeof workersList>[0];
}

const run = async <A, E>(
  listed: Hooks,
  deployment: Deployment,
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof testLayer>>>
) => {
  const { changesNeedGate, mode = "default_deny" } = deployment;
  const connected = "connected" in deployment ? deployment.connected : MINUTE;
  const registry = Ref.makeUnsafe<Registry | undefined>(FUNCTIONS);
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const worker = serve(
    preCallLive(registry, classes),
    statusLive(Ref.makeUnsafe(true), registry, classes),
    deployment.list ?? hooksList(listed),
    workersList([
      harnessWorker(deployment.harness),
      ...(deployment.others ?? []),
      ...(connected === undefined ? [] : [gateWorker(connected)]),
    ]),
    ...GATE_ANSWERS
  ).pipe(
    Layer.provide(
      settings.of({
        asks: ["stock::ask"],
        changesNeedGate,
        deny: ["secrets::*"],
        mode,
        ownSessionReads: [],
        rateLimits: [],
        readOnlyOnly: [],
        reads: ["stock::read", "tasks::draft"],
        reviewedWorkers: ["tasks"],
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
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          III_NAMESPACE: deployment.namespace ?? "",
        })
      )
    ),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  return await Effect.runPromise(effect.pipe(Effect.provide(worker)));
};

const asked = (function_id: string) =>
  call(preCall, {
    call: { arguments: {}, function_id, implicit_namespace: "default" },
    session_id: "s-1",
  });

const withoutAge = ({ created_at_ms: _age, ...rest }: Hook) => ({ ...rest });

/** What every function of the list gets: `continue`, `away`, or `deny` for another reason. */
const answers = (names: readonly string[]) =>
  Effect.all(
    names.map((name) =>
      asked(name).pipe(
        Effect.map(({ decision, reason }) =>
          reason === GATE_AWAY ? "away" : decision
        )
      )
    )
  );

const EVERY = [
  "tasks::list",
  "stock::read",
  "tasks::add",
  "tasks::draft",
  "tasks::share",
  "stock::ask",
  "stock::unsorted",
  "secrets::get",
] as const;

test("with the gate there, reads and changes go on and what asks goes on to it", async () => {
  assert.deepEqual(
    await run(
      hooksOf(hookOf(MINUTE)),
      { changesNeedGate: true },
      answers(EVERY)
    ),
    [
      "continue",
      "continue",
      "continue",
      "continue",
      "continue",
      "continue",
      "deny",
      "deny",
    ]
  );
});

test("while the gate is away, what asks is refused, and changes too where the deployment says so", async () => {
  assert.deepEqual(
    await run(hooksOf(), { changesNeedGate: false }, answers(EVERY)),
    [
      "continue",
      "continue",
      "continue",
      "continue",
      "away",
      "away",
      "deny",
      "deny",
    ]
  );
  assert.deepEqual(
    await run(hooksOf(), { changesNeedGate: true }, answers(EVERY)),
    ["continue", "continue", "away", "away", "away", "away", "deny", "deny"]
  );
});

for (const [mode, off] of [
  ["default_deny", "away"],
  // Mode list knows no mark but who calls it: only the setting holds the rest there.
  ["list", "continue"],
] as const) {
  test(`while the gate is away, what deletes for good is refused, and what no agent calls is denied as ever: ${mode}`, async () => {
    const names = ["tasks::purge", "tasks::sweep"];
    const [without, needed, there] = await Promise.all([
      run(hooksOf(), { changesNeedGate: false, mode }, answers(names)),
      run(hooksOf(), { changesNeedGate: true, mode }, answers(names)),
      run(
        hooksOf(hookOf(MINUTE)),
        { changesNeedGate: true, mode },
        answers(names)
      ),
    ]);
    assert.deepEqual(without, [off, "deny"]);
    assert.deepEqual(needed, ["away", "deny"]);
    assert.deepEqual(there, ["continue", "deny"]);
  });
}

test("in mode list the guard cannot tell a read, so every call needs the gate where changes do", async () => {
  const deployment = { changesNeedGate: true, mode: "list" } as const;
  const names = ["tasks::list", "stock::unsorted"];
  assert.deepEqual(await run(hooksOf(), deployment, answers(names)), [
    "away",
    "away",
  ]);
  assert.deepEqual(
    await run(hooksOf(hookOf(MINUTE)), deployment, answers(names)),
    ["continue", "continue"]
  );
});

test("a gate that came back a moment ago does not count yet, though it answers", async () => {
  const both = ["tasks::add", "tasks::share", "tasks::list"];
  assert.deepEqual(
    await run(hooksOf(hookOf(4500)), { changesNeedGate: true }, answers(both)),
    ["away", "away", "continue"]
  );
  assert.deepEqual(
    await run(hooksOf(hookOf(5100)), { changesNeedGate: true }, answers(both)),
    ["continue", "continue", "continue"]
  );
});

test("a gate that lost its connection for a moment does not count yet, though its hook is old", async () => {
  const names = ["tasks::share", "tasks::list"];
  const old = hooksOf(hookOf(MINUTE));
  assert.deepEqual(
    await run(old, { changesNeedGate: true, connected: 4500 }, answers(names)),
    ["away", "continue"]
  );
  assert.deepEqual(
    await run(
      old,
      { changesNeedGate: true, connected: undefined },
      answers(names)
    ),
    ["away", "continue"]
  );
  assert.deepEqual(
    await run(old, { changesNeedGate: true, connected: 5100 }, answers(names)),
    ["continue", "continue"]
  );
});

test("a gate started again counts by its new hook, beside the suspended one of the old", async () => {
  const died = hookOf(MINUTE, {
    state: "suspended",
    worker: { worker_id: "gate-0" },
  });
  const names = ["tasks::share"];
  assert.deepEqual(
    await run(
      hooksOf(died, hookOf(1000)),
      { changesNeedGate: true, connected: 1100 },
      answers(names)
    ),
    ["away"]
  );
  assert.deepEqual(
    await run(
      hooksOf(died, hookOf(7000)),
      { changesNeedGate: true, connected: 7100 },
      answers(names)
    ),
    ["continue"]
  );
});

test("the next call after the gate died is refused", async () => {
  const now = hooksOf(hookOf(MINUTE));
  const decisions = await run(
    now,
    { changesNeedGate: true },
    Effect.gen(function* dies() {
      const before = yield* answers(["tasks::share"]);
      yield* Ref.set(now, [hookOf(MINUTE, { state: "suspended" })]);
      return [...before, ...(yield* answers(["tasks::share"]))];
    })
  );
  assert.deepEqual(decisions, ["continue", "away"]);
});

test("nor does a gate whose harness is only just back", async () => {
  const names = ["tasks::share", "tasks::list"];
  const old = hooksOf(hookOf(MINUTE));
  assert.deepEqual(
    await run(old, { changesNeedGate: true, harness: 4500 }, answers(names)),
    ["away", "continue"]
  );
  assert.deepEqual(
    await run(old, { changesNeedGate: true, harness: 5100 }, answers(names)),
    ["continue", "continue"]
  );
});

test("another worker that is only just back, or has no name, changes nothing", async () => {
  const young = { ...harnessWorker(100), id: "other-1" };
  const others = [
    { ...young, name: "other" },
    { ...young, name: null },
    { ...young, namespace: "laptop" },
  ];
  assert.deepEqual(
    await run(
      hooksOf(hookOf(MINUTE)),
      { changesNeedGate: true, others },
      answers(["tasks::share"])
    ),
    ["continue"]
  );
});

test("in a namespace of its own, the guard looks for the gate there", async () => {
  const there = {
    namespace: "laptop",
    target: { function_id: "approval::gate", namespace: "laptop" },
  };
  const decisions = await Promise.all(
    [hookOf(MINUTE, there), hookOf(MINUTE)].map(
      async (hook) =>
        await run(
          hooksOf(hook),
          { changesNeedGate: false, namespace: "laptop" },
          answers(["tasks::share"])
        )
    )
  );
  assert.deepEqual(decisions, [["continue"], ["away"]]);
});

test("an old hook of the gate counts beside a new one", async () => {
  assert.deepEqual(
    await run(
      hooksOf(hookOf(1000), hookOf(MINUTE)),
      { changesNeedGate: false },
      answers(["tasks::share"])
    ),
    ["continue"]
  );
});

test("another worker's odd hook does not hide the gate's", async () => {
  const other = { target: { function_id: "other::watch" } };
  const odd = [
    { ...hookOf(MINUTE, other), args: { functions: "shell::*" } },
    { ...hookOf(MINUTE, other), args: [1, 2], state: "error" },
    { id: "nothing else" },
    null,
  ];
  assert.deepEqual(
    await run(
      hooksOf(...odd, hookOf(MINUTE)),
      { changesNeedGate: false },
      answers(["tasks::share"])
    ),
    ["continue"]
  );
});

test("an engine too slow to say counts as no gate, within the time the guard has", async () => {
  const listed = hooksOf(hookOf(MINUTE));
  const started = Date.now();
  const decisions = await run(
    listed,
    { changesNeedGate: false, list: slowHooksList(listed, "4 seconds") },
    answers(["tasks::share"])
  );
  assert.deepEqual(decisions, ["away"]);
  assert.ok(Date.now() - started < 2500);
});

test("only an active hook on every call that refuses on failure counts as the gate", async () => {
  const lacking = {
    "another worker's hook": hooksOf(
      hookOf(MINUTE, { target: { function_id: "other::gate" } })
    ),
    "another namespace": hooksOf(
      hookOf(MINUTE, {
        target: { function_id: "approval::gate", namespace: "laptop" },
      })
    ),
    "goes on when it fails": hooksOf(
      hookOf(MINUTE, { args: { functions: ["*"], on_error: "fail_open" } })
    ),
    "no answer from the engine": Ref.makeUnsafe<
      readonly Schema.Json[] | undefined
    >(undefined),
    "only some chats": hooksOf(
      hookOf(MINUTE, { args: { functions: ["*"], sessions: ["s-2"] } })
    ),
    "only some functions": hooksOf(
      hookOf(MINUTE, { args: { functions: ["shell::*"] } })
    ),
    suspended: hooksOf(hookOf(MINUTE, { state: "suspended" })),
    "with a filter": hooksOf(hookOf(MINUTE, { filters: { input: { a: 1 } } })),
    "without its age": hooksOf(withoutAge(hookOf(MINUTE))),
    "of the harness of another namespace": hooksOf(
      hookOf(MINUTE, { namespace: "laptop" })
    ),
    "with an odd value for failures": hooksOf(
      hookOf(MINUTE, { args: { functions: ["*"], on_error: true } })
    ),
  } satisfies Record<string, Hooks>;
  const decisions = await Promise.all(
    Object.entries<Hooks>(lacking).map(async ([why, listed]) => [
      why,
      ...(await run(
        listed,
        { changesNeedGate: false },
        answers(["tasks::share"])
      )),
    ])
  );
  assert.deepEqual(
    decisions,
    Object.keys(lacking).map((why) => [why, "away"])
  );
});

test("the status says where the gate stands", async () => {
  const gates = await Promise.all(
    [hooksOf(), hooksOf(hookOf(1000)), hooksOf(hookOf(MINUTE))].map(
      async (listed) =>
        await run(
          listed,
          { changesNeedGate: true },
          call(status, {}).pipe(Effect.map(({ gate }) => gate))
        )
    )
  );
  assert.deepEqual(gates, ["away", "settling", "standing"]);
});
