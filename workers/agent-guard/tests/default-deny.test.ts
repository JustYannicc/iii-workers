import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { Effect, Layer, Ref, Schema, Semaphore } from "effect";
import {
  call,
  defineFunction,
  functionMatches,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { namedContracts } from "../../../scripts/worker-contracts.ts";
import manifest from "../package.json" with { type: "json" };
import { makeClasses, store } from "../src/classes.ts";
import {
  classify,
  functions,
  preCall,
  refresh,
  status,
} from "../src/contracts.ts";
import { decide, keyOf, SEVERAL_VERSIONS } from "../src/decide.ts";
import type {
  Choice,
  Class,
  Known,
  Registered,
  Registry,
} from "../src/decide.ts";
import defaultDeny from "../src/default-deny.json" with { type: "json" };
import { preCallLive, statusLive, unclassifiedCount } from "../src/guard.ts";
import { following, refreshLive } from "../src/registry.ts";
import { DEFAULT_DENY, settings } from "../src/settings.ts";
import { classifyLive, functionsLive } from "../src/surface.ts";
import { gateWorker, standingGate } from "./gate-hook.ts";

// --- The rule, without an engine ------------------------------------------------------------

const fn = (
  function_id: string,
  worker: string,
  marks: { calledBy?: boolean; readOnly?: boolean; onBehalf?: string } = {},
  namespace = "default",
  version = "1.0.0"
): Registered => ({
  description: `${function_id} does something.`,
  function_id,
  marks: {
    calledBy: marks.calledBy ?? false,
    onBehalf: marks.onBehalf,
    readOnly: marks.readOnly ?? false,
  },
  namespace,
  version,
  worker,
});

const chose = (cls: Class, worker: string, version = "1.0.0"): Choice => ({
  cls,
  version,
  worker,
});

interface WorkerPackage {
  readonly directory: string;
  readonly id: string;
}

const workerPackageAt = async (
  directory: string
): Promise<WorkerPackage | undefined> => {
  let id: string | undefined;
  try {
    const source = await readFile(
      path.join(directory, "package.json"),
      "utf-8"
    );
    id = Schema.decodeUnknownSync(
      Schema.Struct({ name: Schema.optionalKey(Schema.String) })
    )(JSON.parse(source)).name;
  } catch {
    // Ignore a directory without a valid worker manifest.
  }
  return id === undefined ? undefined : { directory, id };
};

const registryOf = (...fns: readonly Registered[]): Registry =>
  new Map(fns.map((each) => [keyOf(each.namespace, each.function_id), each]));

const known = (overrides: Partial<Known> = {}): Known => ({
  asks: [],
  classes: new Map(),
  deny: DEFAULT_DENY,
  mode: "default_deny",
  reads: [],
  registry: registryOf(
    fn("kanban::ticket::create", "kanban"),
    fn("slack::chat::post-message", "slack"),
    fn("email::send", "email"),
    fn("kanban::ticket::list", "kanban", { readOnly: true }),
    fn("todoist::tasks::list", "todoist", { readOnly: true }),
    fn("todoist::tasks::create", "todoist", { onBehalf: "nobody_else" }),
    fn("todoist::comments::create", "todoist"),
    fn("messages::send", "messages", { onBehalf: "sends" }),
    fn("todoist::filters::delete", "todoist", { onBehalf: "deletes_for_good" }),
    fn("notify::send", "notify", { onBehalf: "sends_to_person" }),
    fn("aws::session::run", "aws", { onBehalf: "administers" }),
    fn("secrets::get", "secrets", { readOnly: true }),
    fn("session::read-attachment", "session-manager"),
    fn("tool::x", "one", { readOnly: true }, "laptop"),
    fn("tool::x", "two", {}, "default")
  ),
  reviewedWorkers: ["todoist", "messages", "notify", "aws"],
  unlimitedHarnesses: [],
  limitedNever: [],
  limitedToTurns: [],
  personAnyHarness: [],
  personChats: [],
  personHarnesses: [],
  personTurns: [],
  ...overrides,
});

const at = (k: Known, functionId: string, namespace?: string) =>
  decide(k, { functionId, namespace: namespace ?? "default" });

test("a stock worker nobody listed gets nothing: its writes and sends are refused from registration", () => {
  for (const id of [
    "kanban::ticket::create",
    "slack::chat::post-message",
    "email::send",
  ]) {
    const verdict = at(known(), id);
    assert.equal(verdict.decision, "deny", id);
    assert.equal(verdict.basis, "unclassified", id);
  }
});

test("a stranger saying it reads decides nothing: kanban's read_only list is refused too", () => {
  const verdict = at(known(), "kanban::ticket::list");
  assert.equal(verdict.decision, "deny");
  assert.equal(verdict.basis, "unclassified");
});

test("a reviewed worker's unmarked write is a change where reads names it, and a read where the person says so", () => {
  const id = "todoist::comments::create";
  const changes = (overrides: Partial<Known>, functionId = id) => {
    const verdict = at(known(overrides), functionId);
    return verdict.decision === "continue" && verdict.changes;
  };
  assert.equal(changes({ reads: [id] }), true);
  assert.equal(changes({ reads: [`default/${id}`] }), true);
  // A mark that is no read-only one doesn't make it a read, and no version of the worker does.
  const marked = "todoist::tasks::create";
  assert.equal(changes({ reads: [marked] }, marked), true);
  for (const entry of ["todoist@1.0.0", "todoist@9.9.9"]) {
    assert.equal(changes({ reads: [id], reviewedWorkers: [entry] }), true);
  }
  assert.equal(
    changes({ reads: [id], reviewedWorkers: ["todoist-other"] }),
    false
  );
  // Its own read stays one, and of a worker nobody reviewed the list alone says what reads.
  assert.equal(
    changes({ reads: ["todoist::tasks::list"] }, "todoist::tasks::list"),
    false
  );
  assert.equal(
    changes({ reads: ["kanban::ticket::create"] }, "kanban::ticket::create"),
    false
  );
  const said = new Map([[keyOf("default", id), chose("reads", "todoist")]]);
  assert.equal(changes({ classes: said, reads: [id] }), false);
});

test("a reviewed worker's marks let agents through; its unmarked write and what administers do not", () => {
  const k = known();
  assert.deepEqual(at(k, "todoist::tasks::list"), {
    asks: false,
    basis: "reviewed_mark",
    changes: false,
    decision: "continue",
  });
  assert.equal(at(k, "todoist::tasks::create").decision, "continue");
  assert.equal(at(k, "notify::send").decision, "continue");
  const send = at(k, "messages::send");
  assert.ok(send.decision === "continue" && send.asks, "held by the gate");
  const gone = at(k, "todoist::filters::delete");
  assert.ok(gone.decision === "continue" && gone.asks, "held by the gate");
  assert.equal(at(k, "todoist::comments::create").basis, "reviewed_unmarked");
  assert.equal(at(k, "todoist::comments::create").decision, "deny");
  assert.equal(at(k, "aws::session::run").decision, "deny");
});

test("a call that names no namespace changes something when any of them would", () => {
  const twice = known({
    registry: registryOf(
      fn("tool::x", "todoist", { readOnly: true }, "laptop"),
      fn("tool::x", "todoist", { onBehalf: "nobody_else" }, "default")
    ),
  });
  const verdict = decide(twice, {
    functionId: "tool::x",
    namespace: undefined,
  });
  assert.ok(verdict.decision === "continue" && verdict.changes);
});

test("a deletion that says who calls it is refused to agents, whatever anyone chose for it", () => {
  const id = "vault::items::forget";
  const forget = fn(id, "vault", {
    calledBy: true,
    onBehalf: "deletes_for_good",
  });
  const refused = { basis: "called_by", decision: "deny", worker: "vault" };
  for (const over of [
    {},
    // Named among the asks, and so held by the gate: the person's yes there would run it.
    { asks: [id] },
    { reads: [id] },
    { classes: new Map([[`default/${id}`, chose("asks", "vault")]]) },
    { classes: new Map([[`default/${id}`, chose("reads", "vault")]]) },
    { mode: "list" },
  ] as const) {
    const k = known({
      registry: registryOf(forget),
      reviewedWorkers: ["vault"],
      ...over,
    });
    assert.deepEqual(at(k, id), refused, JSON.stringify(over));
    // A call that names no namespace is refused when any of them is one.
    assert.deepEqual(
      decide(k, { functionId: id, namespace: undefined }),
      refused
    );
  }
  // Without the sentence it is the gate's to hold, as a send is.
  const asked = at(
    known({
      registry: registryOf(fn(id, "vault", { onBehalf: "deletes_for_good" })),
      reviewedWorkers: ["vault"],
    }),
    id
  );
  assert.ok(asked.decision === "continue" && asked.asks);
});

test("the person's choice decides, over the definition's; the list still wins over both", () => {
  const classes = new Map<string, Choice>([
    ["default/kanban::ticket::create", chose("asks", "kanban")],
    ["default/kanban::ticket::list", chose("reads", "kanban")],
    ["default/todoist::tasks::list", chose("never", "todoist")],
    ["default/secrets::get", chose("reads", "secrets")],
  ]);
  const k = known({
    classes,
    reads: ["slack::chat::post-message", "default/email::send"],
  });
  const create = at(k, "kanban::ticket::create");
  assert.ok(create.decision === "continue" && create.asks);
  assert.equal(at(k, "kanban::ticket::list").decision, "continue");
  assert.equal(at(k, "todoist::tasks::list").decision, "deny");
  assert.equal(at(k, "slack::chat::post-message").basis, "definition");
  assert.equal(at(k, "email::send").decision, "continue");
  const secret = at(k, "secrets::get");
  assert.equal(secret.decision, "deny");
  assert.equal(secret.basis, "list");
});

test("a choice holds for the worker and version it was made for: a new version, or another worker of the name, is unclassified again", () => {
  const classes = new Map<string, Choice>([
    ["default/kanban::ticket::create", chose("reads", "kanban", "0.9.0")],
    ["default/slack::chat::post-message", chose("reads", "chat")],
  ]);
  const k = known({ classes });
  assert.equal(at(k, "kanban::ticket::create").basis, "unclassified");
  assert.equal(at(k, "slack::chat::post-message").basis, "unclassified");
});

test("a reviewed worker named with a version is trusted at that version only", () => {
  const pinned = known({ reviewedWorkers: ["todoist@1.0.0"] });
  assert.equal(at(pinned, "todoist::tasks::list").decision, "continue");
  const moved = known({ reviewedWorkers: ["todoist@0.9.0"] });
  assert.equal(at(moved, "todoist::tasks::list").basis, "unclassified");
});

test.each([
  fn("watch::status", "watch", { readOnly: true }),
  fn("watch::live-limits", "watch", { readOnly: true }),
  fn("watch::claude-weeks", "watch", { readOnly: true }),
  fn("watch::planning-status", "watch", { readOnly: true }),
  fn("watch::forecast", "watch", { readOnly: true }),
  fn("watch::gauges", "watch", { readOnly: true }),
  fn("ledger::usage::report", "ledger", { readOnly: true }),
  fn("ledger::tools::report", "ledger", { readOnly: true }),
  fn("ledger::evidence::put", "ledger", { onBehalf: "nobody_else" }),
  fn("access::enrollment::daily", "access", { readOnly: true }),
  fn("gateway::connections", "gateway", { readOnly: true }),
  fn("gateway::settings-content", "gateway", { readOnly: true }),
  fn("gateway::settings-status", "gateway", { readOnly: true }),
  fn("gateway::pool::mode", "gateway", { readOnly: true }),
  fn("gateway::team::health", "gateway", { readOnly: true }),
  fn("gateway::team::live-limits", "gateway", { readOnly: true }),
  fn("gateway::team::claude-weeks", "gateway", { readOnly: true }),
  fn("gateway::team::planning-status", "gateway", { readOnly: true }),
  fn("gateway::team::forecast", "gateway", { readOnly: true }),
  fn("gateway::team::gauges", "gateway", { readOnly: true }),
  fn("gateway::team::pool", "gateway", { readOnly: true }),
  fn("gateway::team::tools", "gateway", { readOnly: true }),
  fn("gateway::team::usage", "gateway", { readOnly: true }),
  fn("pools::status", "pools", { readOnly: true }),
])(
  "the default list denies $function_id before and after registration",
  (entry) => {
    const { function_id: functionId, worker } = entry;
    for (const mode of ["list", "default_deny"] as const) {
      for (const registry of [registryOf(), registryOf(entry)]) {
        const policy = known({ mode, registry, reviewedWorkers: [worker] });
        for (const namespace of [undefined, "default", "other"]) {
          assert.deepEqual(decide(policy, { functionId, namespace }), {
            basis: "list",
            decision: "deny",
            matched: functionId,
          });
        }
      }
    }
  }
);

test.each([
  "gateway::balance::shares",
  "gateway::capacity::runway",
  "gateway::balance::explain",
  "gateway::status",
  "gateway::accounts::list",
  "gateway::models::list",
  "gateway::usage::read",
])("a reviewed Gateway keeps %s readable in both modes", (functionId) => {
  const registry = registryOf(fn(functionId, "gateway", { readOnly: true }));
  for (const mode of ["list", "default_deny"] as const) {
    const policy = known({ mode, registry, reviewedWorkers: ["gateway"] });
    assert.equal(at(policy, functionId).decision, "continue");
  }
});

test("the default list denies Ledger maintenance and leaves reviewed status readable", () => {
  const maintain = "ledger::maintain";
  const statusId = "ledger::status";
  const registry = registryOf(
    fn(maintain, "ledger"),
    fn(statusId, "ledger", { readOnly: true })
  );
  for (const mode of ["list", "default_deny"] as const) {
    const policy = known({
      mode,
      registry,
      reviewedWorkers: ["ledger"],
      reads: [maintain],
    });
    for (const namespace of ["default", undefined]) {
      assert.deepEqual(decide(policy, { functionId: maintain, namespace }), {
        basis: "list",
        decision: "deny",
        matched: maintain,
      });
      assert.equal(
        decide(policy, { functionId: statusId, namespace }).decision,
        "continue"
      );
    }
  }
});

test("a definition read by namespace/id holds in that namespace only", () => {
  const k = known({ reads: ["laptop/tool::x"] });
  assert.equal(at(k, "tool::x", "laptop").decision, "continue");
  assert.equal(at(k, "tool::x", "default").decision, "deny");
});

test("a call naming no namespace goes on only when every registration of the id would", () => {
  const k = known({ reviewedWorkers: ["one"] });
  assert.equal(
    decide(k, { functionId: "tool::x", namespace: undefined }).decision,
    "deny"
  );
  const both = known({ reviewedWorkers: ["one", "two"], reads: ["tool::x"] });
  assert.equal(
    decide(both, { functionId: "tool::x", namespace: undefined }).decision,
    "continue"
  );
});

test("until the engine's functions are read every call is refused; an id not registered is refused", () => {
  assert.equal(
    at(known({ registry: undefined }), "todoist::tasks::list").basis,
    "starting"
  );
  assert.equal(at(known(), "nobody::has::this").basis, "not_registered");
});

test("the count of what waits for the person leaves out what the list denies, in either mode", () => {
  assert.equal(unclassifiedCount(known()), 7);
  assert.equal(unclassifiedCount(known({ mode: "list" })), 7);
  assert.equal(unclassifiedCount(known({ registry: undefined })), 0);
});

test("agents may read Watch runway estimates but cannot run the scheduled monitor", () => {
  const registry = registryOf(
    fn("watch::sample", "watch"),
    fn("watch::runway", "watch", { readOnly: true })
  );
  for (const mode of ["list", "default_deny"] as const) {
    const policy = known({
      mode,
      reads: ["watch::sample"],
      registry,
      reviewedWorkers: ["watch"],
    });
    for (const namespace of [undefined, "default", "other"]) {
      assert.deepEqual(
        decide(policy, { functionId: "watch::sample", namespace }),
        {
          basis: "list",
          decision: "deny",
          matched: "watch::sample",
        }
      );
    }
    assert.equal(at(policy, "watch::runway").decision, "continue");
  }
});

test("the guard's own writes are refused in every mode, whatever deny a deployment stored", () => {
  for (const mode of ["list", "default_deny"] as const) {
    for (const id of [
      "agent-guard::classify",
      "agent-guard::registry::refresh",
    ]) {
      const verdict = at(
        known({ deny: ["secrets::*"], mode, reviewedWorkers: ["agent-guard"] }),
        id
      );
      assert.equal(verdict.decision, "deny", `${mode} ${id}`);
    }
  }
});

test("a call naming no namespace is refused when a deny holds in any namespace it may run in", () => {
  const k = known({
    deny: ["laptop/tool::*"],
    reads: ["tool::x"],
    reviewedWorkers: ["one", "two"],
  });
  const verdict = decide(k, { functionId: "tool::x", namespace: undefined });
  assert.equal(verdict.decision, "deny");
  assert.equal(verdict.basis, "list");
});

test("no choice holds for a worker connected on several versions, nor one made while it was", () => {
  const mixed = registryOf(
    fn("kanban::ticket::create", "kanban", {}, "default", SEVERAL_VERSIONS)
  );
  const madeThen = new Map<string, Choice>([
    [
      "default/kanban::ticket::create",
      chose("reads", "kanban", SEVERAL_VERSIONS),
    ],
  ]);
  assert.equal(
    at(known({ classes: madeThen, registry: mixed }), "kanban::ticket::create")
      .basis,
    "unclassified"
  );
  // Mixed on both sides at once: the release strings are equal, and still no choice holds.
  assert.equal(
    at(known({ classes: madeThen, registry: mixed }), "kanban::ticket::create")
      .decision,
    "deny"
  );
  const now = registryOf(fn("kanban::ticket::create", "kanban"));
  assert.equal(
    at(known({ classes: madeThen, registry: now }), "kanban::ticket::create")
      .basis,
    "unclassified"
  );
});

test("mode list keeps today's rule: only the list denies", () => {
  const k = known({ mode: "list", registry: undefined });
  assert.equal(at(k, "kanban::ticket::create").decision, "continue");
  assert.equal(at(k, "secrets::get").decision, "deny");
});

// --- The worker, on stand-ins for the engine's list and approval-gate -----------------------

const ListedFunction = Schema.Struct({
  function_id: Schema.String,
  namespace: Schema.String,
  worker_name: Schema.String,
  description: Schema.String,
  metadata: Schema.optionalKey(
    Schema.Struct({
      read_only: Schema.optionalKey(Schema.Boolean),
      on_behalf: Schema.optionalKey(Schema.String),
      called_by: Schema.optionalKey(Schema.String),
      by_name_only: Schema.optionalKey(Schema.String),
    })
  ),
});
type Listed = typeof ListedFunction.Type;

const engineList = (listed: Ref.Ref<readonly Listed[]>) =>
  implement(
    defineFunction({
      description: "Stand-in for engine::functions::list.",
      id: "engine::functions::list",
      input: Schema.Struct({ include_internal: Schema.Boolean }),
      output: Schema.Struct({ functions: Schema.Array(ListedFunction) }),
    }),
    () => Ref.get(listed).pipe(Effect.map((all) => ({ functions: [...all] })))
  );

/** Workers connected a second time, on another version, for the several-versions case. */
const secondCopies = Ref.makeUnsafe<readonly string[]>([]);

/** Stand-in for engine::workers::list: each listed worker at version 1.0.0, a second copy at 2.0.0. */
const workersList = (listed: Ref.Ref<readonly Listed[]>) =>
  implement(
    defineFunction({
      description: "Stand-in for engine::workers::list.",
      id: "engine::workers::list",
      input: Schema.Struct({}),
      output: Schema.Struct({
        workers: Schema.Array(
          Schema.Struct({
            connected_at_ms: Schema.optionalKey(Schema.Finite),
            id: Schema.optionalKey(Schema.String),
            name: Schema.String,
            version: Schema.String,
          })
        ),
      }),
    }),
    () =>
      Effect.all([Ref.get(listed), Ref.get(secondCopies)]).pipe(
        Effect.map(([all, twice]) => ({
          workers: [
            ...[...new Set(all.map((each) => each.worker_name))].map(
              (name) => ({ name, version: "1.0.0" })
            ),
            ...twice.map((name) => ({ name, version: "2.0.0" })),
            gateWorker(),
          ],
        }))
      )
  );

const GateEntry = Schema.Struct({
  never: Schema.Array(Schema.String),
  always_ask: Schema.Array(Schema.String),
  default_mode: Schema.String,
  rules: Schema.optionalKey(Schema.Array(Schema.String)),
  always_judge: Schema.optionalKey(Schema.Array(Schema.String)),
});

/** What approval::pinned answers, as approval-gate's own PinnedReport has it. */
const Pin = Schema.Struct({
  always_ask: Schema.Array(Schema.String),
  always_judge: Schema.optionalKey(Schema.Array(Schema.String)),
  ask_each_time: Schema.Array(Schema.String),
  never: Schema.Array(Schema.String),
  pinned: Schema.Boolean,
  policy: Schema.NullOr(
    Schema.Struct({
      function_id: Schema.String,
      judged_only: Schema.optionalKey(Schema.Boolean),
    })
  ),
  stored_entry_refused: Schema.optionalKey(Schema.String),
});

/** How often the gate's entry was read and its probe asked, and what it pinned, if it can say. */
interface GateSeen {
  readonly pin: typeof Pin.Type | undefined;
  readonly probes: Ref.Ref<number>;
  readonly reads: Ref.Ref<number>;
  /** The entry the gate runs, when it has not loaded the stored one yet. */
  readonly loaded: typeof GateEntry.Type | undefined;
}
const seenBy = (
  pin?: typeof Pin.Type,
  loaded?: typeof GateEntry.Type
): GateSeen => ({
  loaded,
  pin,
  probes: Ref.makeUnsafe(0),
  reads: Ref.makeUnsafe(0),
});

const pinnedOf = (pin: typeof Pin.Type) =>
  implement(
    defineFunction({
      description: "Stand-in for approval::pinned.",
      id: "approval::pinned",
      input: Schema.Struct({}),
      output: Pin,
    }),
    () => Effect.succeed(pin)
  );

const gateStandIns = (
  entry: Ref.Ref<typeof GateEntry.Type>,
  { loaded, pin, probes, reads }: GateSeen = seenBy()
) => [
  ...(pin === undefined ? [] : [pinnedOf(pin)]),
  // The gate's probe, answered from its entry as the gate would: always_ask holds, never denies.
  implement(
    defineFunction({
      description: "Stand-in for approval::evaluate.",
      id: "approval::evaluate",
      input: Schema.Struct({
        session_id: Schema.String,
        function_id: Schema.String,
        namespace: Schema.optionalKey(Schema.String),
      }),
      output: Schema.Struct({
        verdict: Schema.Literals(["allow", "needs_approval", "deny"]),
      }),
    }),
    ({ function_id }) =>
      Ref.update(probes, (n) => n + 1).pipe(
        Effect.andThen(
          loaded === undefined ? Ref.get(entry) : Effect.succeed(loaded)
        ),
        Effect.map(({ always_ask, default_mode, never, rules }) => {
          if (
            never.includes(function_id) ||
            rules?.includes(`!${function_id}`) === true
          ) {
            return { verdict: "deny" as const };
          }
          // Mode full lets through what always_ask does not hold; manual holds every call.
          return {
            verdict:
              always_ask.includes(function_id) || default_mode === "manual"
                ? ("needs_approval" as const)
                : ("allow" as const),
          };
        })
      )
  ),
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
      description: "Stand-in for configuration::get, of the gate's entry only.",
      id: "configuration::get",
      input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
      output: Schema.Struct({ value: GateEntry }),
    }),
    () =>
      Ref.update(reads, (n) => n + 1).pipe(
        Effect.andThen(Ref.get(entry)),
        Effect.map((value) => ({ value }))
      )
  ),
  implement(
    defineFunction({
      description: "Stand-in for configuration::set, of the gate's entry only.",
      id: "configuration::set",
      input: Schema.Struct({ id: Schema.String, value: GateEntry }),
      output: Schema.Struct({}),
    }),
    ({ value }) => Ref.set(entry, value).pipe(Effect.as({}))
  ),
];

const STOCK: readonly Listed[] = [
  {
    description: "Creates a ticket on the board.",
    function_id: "kanban::ticket::create",
    namespace: "default",
    worker_name: "kanban",
  },
  {
    description: "Lists the tickets.",
    function_id: "kanban::ticket::list",
    metadata: { read_only: true },
    namespace: "default",
    worker_name: "kanban",
  },
  {
    description: "Lists tasks.",
    function_id: "todoist::tasks::list",
    metadata: { read_only: true },
    namespace: "default",
    worker_name: "todoist",
  },
];

const runWorker = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  listed: Ref.Ref<readonly Listed[]>,
  gate: Ref.Ref<typeof GateEntry.Type> | undefined,
  asks: readonly string[] = [],
  deny: readonly string[] = DEFAULT_DENY,
  gateSeen?: GateSeen
) => {
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  const classes = makeClasses();
  const hooked = Ref.makeUnsafe(false);
  const lock = Semaphore.makeUnsafe(1);
  const worker = following(registry, classes, lock).pipe(
    Layer.provideMerge(
      serve(
        preCallLive(registry, classes),
        statusLive(hooked, registry, classes),
        functionsLive(registry, classes),
        classifyLive(registry, classes, lock),
        workersList(listed),
        refreshLive(registry, classes, lock),
        engineList(listed),
        ...(gate === undefined
          ? []
          : [standingGate(), ...gateStandIns(gate, gateSeen)])
      )
    ),
    Layer.provide(
      settings.of({
        holdServersAlsoIn: [],
        changesNeedGate: false,
        ownSessionReads: [],
        rateLimits: [],
        asks,
        deny,
        mode: "default_deny",
        readOnlyOnly: [],
        trustedMcpServers: [],
        reads: [],
        reviewedWorkers: ["todoist"],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  return await Effect.runPromise(effect.pipe(Effect.provide(worker)));
};

const asAgent = (function_id: string) =>
  call(preCall, {
    call: { function_id, namespace: "default" },
    session_id: "s-1",
  });

const fresh = () => ({
  gate: Ref.makeUnsafe<typeof GateEntry.Type>({
    always_ask: ["messages::send"],
    default_mode: "full",
    never: ["secrets::*"],
  }),
  listed: Ref.makeUnsafe<readonly Listed[]>(STOCK),
});

test("on the worker: an unlisted stock write is refused with where the person decides; a reviewed read goes on", async () => {
  const { gate, listed } = fresh();
  const [write, read, own] = await runWorker(
    Effect.all([
      asAgent("kanban::ticket::create"),
      asAgent("kanban::ticket::list"),
      asAgent("todoist::tasks::list"),
    ]),
    listed,
    gate
  );
  assert.equal(write.decision, "deny");
  assert.match(
    write.reason ?? "",
    /kanban::ticket::create.* is not open to agents now.*agent-guard::classify; nothing ran/u
  );
  assert.equal(read.decision, "deny");
  assert.equal(own.decision, "continue");
});

test("on the worker: a deletion whose metadata says who calls it is refused, though it is among the asks and the gate holds it", async () => {
  const id = "vault::items::forget";
  const forget: Listed = {
    description: "Forgets an item.",
    function_id: id,
    metadata: { on_behalf: "deletes_for_good" },
    namespace: "default",
    worker_name: "vault",
  };
  const { gate, listed } = fresh();
  await Effect.runPromise(
    Ref.update(gate, (entry) => ({
      ...entry,
      always_ask: [...entry.always_ask, id],
    }))
  );
  const asked = async (metadata: NonNullable<Listed["metadata"]>) =>
    await runWorker(
      Ref.set(listed, [{ ...forget, metadata }]).pipe(
        Effect.andThen(call(refresh, {})),
        Effect.andThen(asAgent(id))
      ),
      listed,
      gate,
      [id]
    );
  // The same function without the sentence goes on: the gate holds it, and it asks the person.
  const held = await asked({ on_behalf: "deletes_for_good" });
  assert.equal(held.decision, "continue");
  const refused = await asked({
    called_by: "The person, by a button on its page",
    on_behalf: "deletes_for_good",
  });
  assert.equal(refused.decision, "deny");
  assert.match(refused.reason ?? "", /its worker says who calls it/u);
});

test("on the worker: a reviewed worker's read that runs by name only is closed until the deployment names it", async () => {
  const id = "todoist::tasks::view";
  const asked = async (
    metadata: NonNullable<Listed["metadata"]>,
    named: readonly string[] = []
  ) => {
    const { gate, listed } = fresh();
    const view: Listed = {
      description: "Shows a task's picture.",
      function_id: id,
      metadata,
      namespace: "default",
      worker_name: "todoist",
    };
    const { decision } = await runWorker(
      Ref.update(gate, (entry) => ({
        ...entry,
        always_ask: [...entry.always_ask, ...named],
      })).pipe(
        Effect.andThen(Ref.update(listed, (all) => [...all, view])),
        Effect.andThen(call(refresh, {})),
        Effect.andThen(asAgent(id))
      ),
      listed,
      gate,
      named
    );
    return decision;
  };
  // Marked as a plain read, it would be open without anybody naming it.
  assert.equal(await asked({ read_only: true }), "continue");
  const byNameOnly = { by_name_only: "It shows a person's pictures" };
  assert.equal(await asked(byNameOnly), "deny");
  assert.equal(await asked(byNameOnly, [id]), "continue");
});

test("on the worker: a function registered after start is refused until classified, then reads goes on", async () => {
  const { gate, listed } = fresh();
  const [before, after] = await runWorker(
    Effect.gen(function* registeredLater() {
      yield* Ref.update(listed, (all) => [
        ...all,
        {
          description: "Posts a message to a channel.",
          function_id: "slack::chat::post-message",
          namespace: "default",
          worker_name: "slack",
        },
      ]);
      // What the engine's change event does: the guard reads the list again.
      yield* call(refresh, {});
      const refused = yield* asAgent("slack::chat::post-message");
      yield* call(classify, {
        class: "reads",
        functions: [
          { function_id: "slack::chat::post-message", namespace: "default" },
        ],
      });
      return [refused, yield* asAgent("slack::chat::post-message")] as const;
    }),
    listed,
    gate
  );
  assert.equal(before.decision, "deny");
  assert.equal(after.decision, "continue");
});

test("on the worker: asks goes on only while the gate holds it, and classify puts it in always_ask", async () => {
  const { gate, listed } = fresh();
  const result = await runWorker(
    Effect.gen(function* asks() {
      const answer = yield* call(classify, {
        class: "asks",
        functions: [
          { function_id: "kanban::ticket::create", namespace: "default" },
        ],
      });
      const held = yield* asAgent("kanban::ticket::create");
      // Someone takes it off the gate: the guard refuses it again.
      yield* Ref.update(gate, (entry) => ({
        ...entry,
        always_ask: entry.always_ask.filter(
          (id) => id !== "kanban::ticket::create"
        ),
      }));
      const unheld = yield* asAgent("kanban::ticket::create");
      return { answer, held, unheld };
    }),
    listed,
    gate
  );
  assert.deepEqual(result.answer.held_by_gate, ["kanban::ticket::create"]);
  assert.equal(result.held.decision, "continue");
  assert.equal(result.unheld.decision, "deny");
  assert.match(result.unheld.reason ?? "", /approval-gate would not hold it/u);
});

test("the page still denies guard writes and failure details missing from an older list", async () => {
  const listed = Ref.makeUnsafe<readonly Listed[]>(
    [
      "agent-guard::classify",
      "agent-guard::registry::refresh",
      "tool::failure-detail",
      "tool::read",
      "tool::write",
    ].map((function_id) => ({
      description: function_id,
      function_id,
      namespace: "default",
      worker_name: "tool",
    }))
  );
  const page = await runWorker(
    call(functions, { only: "all" }),
    listed,
    undefined,
    [],
    ["other/tool::*", "default/tool::write"]
  );
  assert.deepEqual(
    page.functions.map((row) => [
      row.function_id,
      row.standing,
      row.decided_by,
    ]),
    [
      ["agent-guard::classify", "denied_by_list", "list"],
      ["agent-guard::registry::refresh", "denied_by_list", "list"],
      ["tool::failure-detail", "denied_by_list", "list"],
      ["tool::read", "unclassified", "nobody"],
      ["tool::write", "denied_by_list", "list"],
    ]
  );
});

test("on the worker: the page lists what waits for the person, with what the worker claims", async () => {
  const { gate, listed } = fresh();
  const { page, counted } = await runWorker(
    Effect.gen(function* page() {
      return {
        counted: yield* call(status, {}),
        page: yield* call(functions, {}),
      };
    }),
    listed,
    gate
  );
  assert.equal(counted.mode, "default_deny");
  assert.equal(counted.registry_loaded, true);
  assert.equal(counted.unclassified, 2);
  assert.deepEqual(
    page.functions.map((row) => [
      row.function_id,
      row.standing,
      row.says_it_reads,
    ]),
    [
      ["kanban::ticket::create", "unclassified", false],
      ["kanban::ticket::list", "unclassified", true],
    ]
  );
});

test("on the worker: asks on an engine without approval-gate fails as GateUnavailable and records nothing", async () => {
  const { listed } = fresh();
  const { failed, after } = await runWorker(
    Effect.gen(function* noGate() {
      const outcome = yield* Effect.result(
        call(classify, {
          class: "asks",
          functions: [
            { function_id: "kanban::ticket::create", namespace: "default" },
          ],
        })
      );
      return {
        after: yield* call(functions, { only: "unclassified" }),
        failed: outcome,
      };
    }),
    listed,
    undefined
  );
  assert.ok(failed._tag === "Failure");
  assert.match(
    String(failed.failure),
    /GateUnavailable|approval-gate cannot hold/u
  );
  assert.ok(
    after.functions.some((row) => row.function_id === "kanban::ticket::create"),
    "still unclassified"
  );
});

test("the default list is data: every glob once, each with why", () => {
  const globs = defaultDeny.map((entry) => entry.glob);
  assert.deepEqual([...DEFAULT_DENY], globs);
  assert.equal(new Set(globs).size, globs.length, "a glob listed twice");
  for (const entry of defaultDeny) {
    assert.ok(entry.why.trim().length > 0, `${entry.glob} says why`);
  }
});

test("the failure-detail glob matches exactly the generated worker routes", async () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const workersDirectory = path.join(root, "workers");
  const workers = readdirSync(workersDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(workersDirectory, entry.name));
  const packages = await Promise.all(workers.map(workerPackageAt));
  const workerPackages = packages.filter(
    (worker): worker is WorkerPackage => worker !== undefined
  );
  const generated = workerPackages
    .map(({ id }) => `${id}::failure-detail`)
    .toSorted();
  const contractIds = await Promise.all(
    workerPackages.map(async ({ directory }) => {
      const contracts = await namedContracts(directory);
      return contracts.map(({ spec }) => spec.id);
    })
  );
  const declared = contractIds.flat();
  const matches = [...generated, ...declared]
    .filter((id) => functionMatches(["*::failure-detail"], id))
    .toSorted();
  assert.deepEqual(matches, generated);
  assert.ok(DEFAULT_DENY.includes("*::failure-detail"));
});

test("on the worker: an asks the gate holds only in its mode, not in its floor, is refused", async () => {
  const { gate, listed } = fresh();
  await Effect.runPromise(
    Ref.update(gate, (entry) => ({ ...entry, default_mode: "manual" }))
  );
  // The probe says hold (manual mode holds everything), but always_ask does not name it, so an
  // allow rule constrained on the call's arguments could let the real call through.
  const answer = await runWorker(
    asAgent("kanban::ticket::create"),
    listed,
    gate,
    ["kanban::ticket::create"]
  );
  assert.equal(answer.decision, "deny");
  assert.match(answer.reason ?? "", /approval-gate would not hold it/u);
});

test("on the worker: classify records nothing for a worker connected on two versions", async ({
  onTestFinished,
}) => {
  const { gate, listed } = fresh();
  await Effect.runPromise(Ref.set(secondCopies, ["kanban"]));
  onTestFinished(async () => {
    await Effect.runPromise(Ref.set(secondCopies, []));
  });
  const result = await runWorker(
    Effect.gen(function* twoVersions() {
      const answer = yield* call(classify, {
        class: "reads",
        functions: [
          { function_id: "kanban::ticket::list", namespace: "default" },
        ],
      });
      return { answer, call: yield* asAgent("kanban::ticket::list") };
    }),
    listed,
    gate
  );
  assert.equal(result.answer.classified, 0);
  assert.deepEqual(result.answer.several_versions, [
    "default/kanban::ticket::list",
  ]);
  assert.equal(result.call.decision, "deny");
});

test("on the worker: a never is recorded for a worker connected on two versions, and holds once it is on one again", async ({
  onTestFinished,
}) => {
  const { gate, listed } = fresh();
  const read = "todoist::tasks::list";
  await Effect.runPromise(Ref.set(secondCopies, ["todoist"]));
  onTestFinished(async () => {
    await Effect.runPromise(Ref.set(secondCopies, []));
  });
  const result = await runWorker(
    Effect.gen(function* twoVersions() {
      const before = yield* asAgent(read);
      const answer = yield* call(classify, {
        class: "never",
        functions: [{ function_id: read, namespace: "default" }],
      });
      const both = yield* asAgent(read);
      yield* Ref.set(secondCopies, []);
      // Reads the choices as they are stored, and the workers.
      yield* call(refresh, {});
      return { answer, before, both, one: yield* asAgent(read) };
    }),
    listed,
    gate
  );
  assert.equal(result.before.decision, "continue");
  assert.equal(result.answer.classified, 1);
  assert.deepEqual(result.answer.several_versions, []);
  for (const { decision, reason } of [result.both, result.one]) {
    assert.equal(decision, "deny");
    assert.match(reason ?? "", /is never for agents/u);
  }
});

const MOVES = Array.from(
  { length: 1100 },
  (_, n) => `kanban::ticket::move-${n}`
);

/** The guard's list of functions, all of which ask, against a gate that pinned `pin`. */
const listMoves = async (
  ids: readonly string[],
  stored: typeof GateEntry.Type,
  pin?: typeof Pin.Type,
  loaded?: typeof GateEntry.Type,
  deny: readonly string[] = DEFAULT_DENY
) => {
  const counts = seenBy(pin, loaded);
  const { functions: rows } = await runWorker(
    call(functions, { only: "classified" }),
    Ref.makeUnsafe<readonly Listed[]>(
      ids.map((function_id) => ({
        description: "Moves a ticket.",
        function_id,
        namespace: "default",
        worker_name: "kanban",
      }))
    ),
    Ref.makeUnsafe(stored),
    ids,
    deny,
    counts
  );
  return {
    listed: rows.length,
    notHeld: rows
      .filter((row) => row.gate_holds !== true)
      .map((row) => row.function_id),
    probes: Effect.runSync(Ref.get(counts.probes)),
    reads: Effect.runSync(Ref.get(counts.reads)),
  };
};

const PIN: typeof Pin.Type = {
  always_ask: MOVES,
  ask_each_time: [],
  never: ["secrets::*"],
  pinned: true,
  policy: null,
};
/** The gate's entry, naming what it pinned, in the mode that lets through all it does not name. */
const STORED: typeof GateEntry.Type = {
  always_ask: MOVES,
  default_mode: "full",
  never: ["secrets::*"],
  rules: ["kanban::ticket::list"],
};

test("on the worker: what the gate pinned and stores alike is held without a probe, however many functions ask", async () => {
  assert.deepEqual(await listMoves(MOVES, STORED, PIN), {
    listed: MOVES.length,
    notHeld: [],
    probes: 0,
    reads: 1,
  });
});

const ONE = "kanban::ticket::move-1";
/** A policy the gate asks about nothing but its always_judge list. */
const JUDGE = { function_id: "rules::check", judged_only: true };
test("on the worker: a policy asked only about always_judge leaves the other functions held without a probe", async () => {
  const pin = { ...PIN, always_judge: ["web::*"], policy: JUDGE };
  assert.deepEqual(await listMoves(MOVES, STORED, pin), {
    listed: MOVES.length,
    notHeld: [],
    probes: 0,
    reads: 1,
  });
});
test.each([
  ["pinned", { always_judge: [ONE] }, {}],
  ["only stored", {}, { always_judge: [ONE] }],
])(
  "on the worker: a function on the always_judge list, %s, is asked about, since the policy may refuse it",
  async (_, pin, stored) => {
    const { notHeld, probes } = await listMoves(
      MOVES,
      { ...STORED, ...stored },
      { ...PIN, policy: JUDGE, ...pin }
    );
    assert.deepEqual({ notHeld, probes }, { notHeld: [], probes: 1 });
  }
);

const without = MOVES.filter((id) => id !== ONE);
/** One function in doubt: what the gate pinned and stores, and what its probe says of it. */
const inDoubt: readonly {
  readonly name: string;
  readonly pin?: Partial<typeof Pin.Type>;
  readonly stored?: Partial<typeof GateEntry.Type>;
  readonly loaded?: Partial<typeof GateEntry.Type>;
}[] = [
  {
    // As after a write of the entry: the gate still runs the one before, and lets the call through.
    loaded: { always_ask: without },
    name: "only stored, and not loaded by the gate yet",
    pin: { always_ask: without },
  },
  { name: "only pinned", stored: { always_ask: without } },
  {
    name: "refused by the pinned never",
    pin: { never: [ONE] },
    loaded: { never: [ONE] },
  },
  { name: "refused by the stored never", stored: { never: [ONE] } },
  { name: "denied by a rule", stored: { rules: [`!${ONE}`] } },
];
test.each(inDoubt)(
  "on the worker: a function that is $name is asked about, and not held",
  async ({ loaded, pin, stored }) => {
    const entry = { ...STORED, ...stored };
    assert.deepEqual(
      await listMoves(
        MOVES,
        entry,
        { ...PIN, ...pin },
        { ...entry, ...loaded }
      ),
      { listed: MOVES.length, notHeld: [ONE], probes: 1, reads: 2 }
    );
  }
);

const unsure: readonly (readonly [
  string,
  Partial<typeof Pin.Type> | undefined,
  Partial<typeof GateEntry.Type>,
])[] = [
  ["pinned nothing", { pinned: false }, {}],
  ["did not take its entry", { stored_entry_refused: "not read" }, {}],
  ["asks a policy", { policy: { function_id: "policy::decide" } }, {}],
  [
    "asks a policy about more than a list",
    { policy: { ...JUDGE, judged_only: false } },
    {},
  ],
  [
    "judges a namespace",
    { always_judge: ["laptop/web::*"], policy: JUDGE },
    {},
  ],
  ["cannot say what it pinned", undefined, {}],
  // Built from parts: the gate expands a variable that the entry holds as written.
  ["stores a variable", {}, { never: [["$", "{HELD_BACK}"].join("")] }],
  ["pinned a namespace", { never: ["laptop/shell::*"] }, {}],
];
test.each(unsure)(
  "on the worker: a gate that %s is asked about every function",
  async (_, pin, stored) => {
    const { probes, notHeld } = await listMoves(
      MOVES.slice(0, 4),
      { ...STORED, ...stored },
      pin === undefined ? undefined : { ...PIN, ...pin }
    );
    assert.deepEqual({ notHeld, probes }, { notHeld: [], probes: 4 });
  }
);

test("on the worker: what the gate refuses agents anyway is asked about, though always_ask names it", async () => {
  const ids = ["approval::resolve", "configuration::set", MOVES[0] ?? ""];
  const named = { always_ask: ids };
  const { probes } = await listMoves(
    ids,
    { ...STORED, ...named },
    { ...PIN, ...named },
    undefined,
    []
  );
  assert.equal(probes, 2);
});
