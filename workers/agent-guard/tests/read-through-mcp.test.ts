// One tool on every account of an MCP service (`mcp::<service>-*::<tool>`): a read opens by its name
// and its server's mark together, asked at the call, and what `asks` holds goes to the gate unmarked.
import assert from "node:assert/strict";

import { Effect, Layer, Ref, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { makeClasses, store } from "../src/classes.ts";
import { functions, preCall, status } from "../src/contracts.ts";
import { decide, keyOf, SEVERAL_VERSIONS } from "../src/decide.ts";
import type { Choice, Class, Known, Registered } from "../src/decide.ts";
import { preCallLive, statusLive } from "../src/guard.ts";
import { functionInfo } from "../src/marks.ts";
import { trustsServer } from "../src/mcp-names.ts";
import { settings } from "../src/settings.ts";
import { functionsLive } from "../src/surface.ts";
import {
  gateWorker,
  harnessWorker,
  hooksList,
  hooksOf,
  standingGate,
  workersList,
} from "./gate-hook.ts";

const FIND = "mcp::sentry-work::find_projects";
const READS = "mcp::sentry-*::find_projects";
const EXECUTE = "mcp::cloudflare-main-2::execute";
const ASKS = "mcp::cloudflare-*::execute";

const fn = (
  function_id: string,
  worker = "mcp-client",
  namespace = "default"
): Registered => ({
  description: function_id,
  function_id,
  marks: { calledBy: false, onBehalf: undefined, readOnly: false },
  namespace,
  version: "0.2.5",
  worker,
});
const registryOf = (...all: readonly Registered[]) =>
  new Map(all.map((each) => [keyOf(each.namespace, each.function_id), each]));

interface Rules {
  readonly asks?: readonly string[];
  readonly classes?: ReadonlyMap<string, Choice>;
  readonly deny?: readonly string[];
  readonly mode?: Known["mode"];
  readonly reads?: readonly string[];
}
const chosen = (
  id: string,
  cls: Class,
  version = "0.2.5",
  worker = "mcp-client"
): ReadonlyMap<string, Choice> =>
  new Map([[`default/${id}`, { cls, version, worker }]]);

const at = (rules: Rules, registered: Registered, namespace = "default") =>
  decide(
    {
      asks: [],
      classes: new Map(),
      deny: [],
      mode: "default_deny",
      reads: [],
      registry: registryOf(registered),
      reviewedWorkers: [],
      unlimitedHarnesses: [],
      limitedNever: [],
      limitedToTurns: [],
      personAnyHarness: [],
      personChats: [],
      personHarnesses: [],
      personTurns: [],
      ...rules,
    },
    { functionId: registered.function_id, namespace }
  );

test("an entry for every account names that tool on that service's accounts, and is a read", () => {
  for (const id of [FIND, "mcp::sentry-main-2::find_projects"]) {
    assert.deepEqual(at({ reads: [READS] }, fn(id)), {
      asks: false,
      basis: "definition",
      changes: false,
      decision: "continue",
      onlyMarked: READS,
    });
  }
});

test.each([
  ["another service's server", "mcp::linear-work::find_projects"],
  ["a server without an account", "mcp::sentry::find_projects"],
  ["an empty account", "mcp::sentry-::find_projects"],
  ["an account past the ::", "mcp::sentry-a::b::find_projects"],
  ["another tool", "mcp::sentry-work::find_projects_all"],
  ["a server that only ends like it", "mcp::my-sentry-work::find_projects"],
])("%s stays closed", (_what, id) => {
  assert.equal(at({ reads: [READS] }, fn(id)).basis, "unclassified");
  assert.equal(at({ asks: [READS] }, fn(id)).basis, "unclassified");
});

test.each([
  "mcp::*::find_projects",
  "mcp::sentry*::find_projects",
  "mcp::sentry*::*",
  "mcp::*::*",
  "mcp::*",
  "mcp::sentry-work::*",
  "mcp::sentry-*::*::*",
  "mcp::sentry-*::find_*",
  "mcp::*-*::find_projects",
  "mcp::-*::find_projects",
  "mcp::sentry-w*::find_projects",
  "*",
])("any other text with a * names nothing: %s", (entry) => {
  assert.equal(at({ reads: [entry] }, fn(FIND)).basis, "unclassified");
  assert.equal(at({ asks: [entry] }, fn(FIND)).basis, "unclassified");
});

test("such an id of another worker than mcp-client stays closed, by either setting", () => {
  const other = fn(FIND, "helper");
  assert.equal(at({ reads: [READS] }, other).basis, "unclassified");
  assert.equal(at({ asks: [READS] }, other).basis, "unclassified");
});

test("a namespace before the entry keeps it there, as before an exact id", () => {
  const laptop = fn(FIND, "mcp-client", "laptop");
  const rules = { reads: [`laptop/${READS}`] };
  assert.equal(at(rules, laptop, "laptop").decision, "continue");
  assert.equal(at(rules, fn(FIND)).basis, "unclassified");
});

test("deny wins, then the person's choice, then asks, then reads; an exact read needs no mark of its own", () => {
  const both = { asks: [READS], reads: [READS] };
  const denied = at({ ...both, deny: ["mcp::sentry-*::*"] }, fn(FIND));
  assert.equal(denied.basis, "list");
  const never = at({ ...both, classes: chosen(FIND, "never") }, fn(FIND));
  assert.deepEqual([never.decision, never.basis], ["deny", "person"]);
  const asked = at(both, fn(FIND));
  assert.ok(asked.decision === "continue" && asked.asks && asked.asksByName);
  assert.equal(asked.onlyMarked, undefined);
  assert.deepEqual(at({ reads: [FIND] }, fn(FIND)), {
    asks: false,
    basis: "definition",
    changes: false,
    decision: "continue",
  });
});

test("a call that may reach two registrations takes the stricter of what opens them", () => {
  const twice = registryOf(fn(FIND), fn(FIND, "mcp-client", "laptop"));
  const verdict = decide(
    {
      asks: [`laptop/${FIND}`],
      classes: new Map(),
      deny: [],
      mode: "default_deny",
      reads: [READS],
      registry: twice,
      reviewedWorkers: [],
      unlimitedHarnesses: [],
      limitedNever: [],
      limitedToTurns: [],
      personAnyHarness: [],
      personChats: [],
      personHarnesses: [],
      personTurns: [],
    },
    { functionId: FIND, namespace: undefined }
  );
  assert.ok(verdict.decision === "continue" && verdict.asks);
  assert.equal(verdict.onlyMarked, READS);
  assert.equal(verdict.asksByName, undefined);
});

test("a server is trusted by its name or as an account of a service", () => {
  assert.ok(trustsServer(["sentry-*"], "sentry-work"));
  assert.ok(trustsServer(["sentry-work"], "sentry-work"));
  for (const [entry, server] of [
    ["sentry-*", "sentry"],
    ["sentry-*", "sentry-"],
    ["sentry-*", "linear-work"],
    ["sentry-*", "sentry-a::b"],
    ["sentry*", "sentry-work"],
    ["*", "sentry-work"],
    ["-*", "-work"],
  ] as const) {
    assert.ok(!trustsServer([entry], server), `${entry} ${server}`);
  }
});

// --- Through the hook, on stand-ins for the engine's description and approval-gate -----------

type Info = Omit<typeof functionInfo.output.Type, "function_id">;

/** A tool as mcp-client registers it, described as the engine does. */
const described = (
  server: string,
  tool: string,
  annotations?: Record<string, Schema.Json>,
  worker_name = "mcp-client"
): Info => ({
  metadata: {
    mcp: {
      server,
      tool,
      ...(annotations !== undefined && { annotations }),
    },
  },
  namespace: "default",
  worker_name,
});
const marked = described("sentry-work", "find_projects", {
  readOnlyHint: true,
});

/** approval-gate, holding exactly `held` but what the person approved always in the chat s-1. */
const gateHolding = (held: readonly string[], approved: readonly string[]) => [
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
    () => Effect.succeed({ value: { always_ask: held, never: [] } })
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
        verdict: Schema.Literals(["allow", "needs_approval"]),
      }),
    }),
    ({ function_id }) =>
      Effect.succeed({
        verdict:
          held.includes(function_id) && !approved.includes(function_id)
            ? ("needs_approval" as const)
            : ("allow" as const),
      })
  ),
  implement(
    defineFunction({
      description: "Stand-in for approval::get-settings.",
      id: "approval::get-settings",
      input: Schema.Struct({ session_id: Schema.String }),
      output: Schema.Struct({ settings: Schema.Json }),
    }),
    ({ session_id }) =>
      Effect.succeed({
        settings: {
          approved_always: (session_id === "s-1" ? approved : []).map(
            (function_id) => ({
              function_id,
              granted_at: 1,
              granted_by: "user",
              namespace: "default",
            })
          ),
          mode: "full",
        },
      })
  ),
];

interface Deployment extends Rules {
  readonly gate?: "standing" | "away";
  /** What the gate holds, and what mcp-client registered. */
  readonly held?: readonly string[];
  /** What the person chose "Approve always" for in the chat s-1. */
  readonly approved?: readonly string[];
  readonly registered?: readonly string[];
  /** What the engine says of the function; undefined: it never answers. */
  readonly info?: Ref.Ref<Info | undefined>;
  /** What it says of FIND's second registration, in the namespace laptop. */
  readonly inLaptop?: Info;
  readonly readOnlyOnly?: readonly string[];
  readonly reviewed?: readonly string[];
  readonly changesNeedGate?: boolean;
  /** The registered ones whose worker says who calls them. */
  readonly calledBy?: readonly string[];
  readonly trusted?: readonly string[];
}

const run = async <A, E>(
  deployment: Deployment,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const info = deployment.info ?? Ref.makeUnsafe<Info | undefined>(marked);
  const registry = Ref.makeUnsafe<Known["registry"]>(
    registryOf(
      ...(deployment.registered ?? [FIND, EXECUTE]).map((id) => ({
        ...fn(id),
        marks: {
          calledBy: deployment.calledBy?.includes(id) ?? false,
          onBehalf: undefined,
          readOnly: false,
        },
      })),
      ...(deployment.inLaptop === undefined
        ? []
        : [fn(FIND, "mcp-client", "laptop")])
    )
  );
  const classes = makeClasses(deployment.classes);
  const away = deployment.gate === "away";
  const worker = serve(
    preCallLive(registry, classes),
    statusLive(Ref.makeUnsafe(true), registry, classes),
    functionsLive(registry, classes),
    // Strictly in the namespace it is asked for, else where a call naming none goes: default.
    implement(functionInfo, ({ function_id, namespace }) =>
      (namespace === "laptop" && deployment.inLaptop !== undefined
        ? Effect.succeed(deployment.inLaptop)
        : Ref.get(info)
      ).pipe(
        Effect.flatMap((said) =>
          said === undefined
            ? Effect.never
            : Effect.succeed({ ...said, function_id })
        )
      )
    ),
    away ? hooksList(hooksOf()) : standingGate(),
    workersList([harnessWorker(), ...(away ? [] : [gateWorker()])]),
    ...gateHolding(deployment.held ?? [EXECUTE], deployment.approved ?? [])
  ).pipe(
    Layer.provide(
      settings.of({
        holdServersAlsoIn: [],
        asks: deployment.asks ?? [],
        changesNeedGate: deployment.changesNeedGate ?? false,
        deny: deployment.deny ?? [],
        mode: deployment.mode ?? "default_deny",
        ownSessionReads: [],
        rateLimits: [],
        readOnlyOnly: deployment.readOnlyOnly ?? ["mcp::*"],
        reads: deployment.reads ?? [],
        reviewedWorkers: deployment.reviewed ?? [],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
        trustedMcpServers: deployment.trusted ?? ["sentry-*"],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  return await Effect.runPromise(effect.pipe(Effect.provide(worker)));
};

const asked = (function_id: string, namespace?: string) =>
  call(preCall, {
    call: {
      function_id,
      implicit_namespace: "default",
      ...(namespace !== undefined && { namespace }),
    },
    session_id: "s-1",
  });
const answer = async (deployment: Deployment, function_id = FIND) =>
  await run(deployment, asked(function_id));

/** The answers while `readOnlyOnly` names every MCP tool, and while it names nothing. */
const onBoth = async (deployment: Deployment) =>
  await Promise.all(
    [["mcp::*"], []].map(
      async (readOnlyOnly) => await answer({ ...deployment, readOnlyOnly })
    )
  );

test("a listed read goes on while its trusted server marks it, whether or not readOnlyOnly names it", async () => {
  for (const open of await onBoth({ reads: [READS] })) {
    assert.equal(open.decision, "continue");
  }
  // The mark alone opens nothing.
  const unnamed = await answer({});
  assert.match(unnamed.reason ?? "", /is not open to agents now/u);
});

test.each([
  ["no mark", described("sentry-work", "find_projects")],
  [
    "a false mark",
    described("sentry-work", "find_projects", { readOnlyHint: false }),
  ],
  [
    "a mark that is no boolean",
    described("sentry-work", "find_projects", { readOnlyHint: "true" }),
  ],
  [
    "metadata naming another trusted server",
    described("sentry-home", "find_projects", { readOnlyHint: true }),
  ],
  [
    "metadata naming another tool",
    described("sentry-work", "whoami", { readOnlyHint: true }),
  ],
  [
    "mcp-client's own read, not a server's tool",
    {
      ...marked,
      metadata: { mcp: { instructions: true, server: "sentry-work" } },
    },
  ],
  [
    "another worker holding the id by now",
    described("sentry-work", "find_projects", { readOnlyHint: true }, "helper"),
  ],
  ["another namespace", { ...marked, namespace: "laptop" }],
  ["no metadata", { namespace: "default", worker_name: "mcp-client" }],
  ["no answer", undefined],
] satisfies [string, Info | undefined][])(
  "a listed read stays closed on %s, also when readOnlyOnly is empty",
  async (_what, said) => {
    const info = Ref.makeUnsafe<Info | undefined>(said);
    for (const refused of await onBoth({ info, reads: [READS] })) {
      assert.equal(refused.decision, "deny");
      assert.match(
        refused.reason ?? "",
        /mcp::sentry-\*::find_projects is open only when marked read-only/u
      );
    }
  }
);

test("metadata naming another server closes an exact read too, where the mark is asked", async () => {
  const info = Ref.makeUnsafe<Info | undefined>(
    described("sentry-home", "find_projects", { readOnlyHint: true })
  );
  const refused = await answer({ info, reads: [FIND] });
  assert.match(refused.reason ?? "", /not the one in its id/u);
});

test.each([[[]], [["linear-*"]], [["sentry-home"]]])(
  "a listed read of a server nobody trusts stays closed: %j",
  async (trusted: readonly string[]) => {
    for (const refused of await onBoth({ reads: [READS], trusted })) {
      assert.match(refused.reason ?? "", /not one whose marks are trusted/u);
    }
  }
);

test("a mark that turns false between two calls closes the tool at the next", async () => {
  const info = Ref.makeUnsafe<Info | undefined>(marked);
  const [before, after] = await run(
    { info, reads: [READS] },
    Effect.gen(function* twice() {
      const first = yield* asked(FIND);
      yield* Ref.set(
        info,
        described("sentry-work", "find_projects", { readOnlyHint: false })
      );
      return [first, yield* asked(FIND)] as const;
    })
  );
  assert.equal(before.decision, "continue");
  assert.equal(after.decision, "deny");
});

const unmarked = () =>
  Ref.makeUnsafe<Info | undefined>(described("cloudflare-main-2", "execute"));

test.each([
  ["the setting, for every account", { asks: [ASKS] }],
  ["the setting, by its id", { asks: [EXECUTE] }],
  ["the person", { classes: chosen(EXECUTE, "asks") }],
] satisfies [string, Rules][])(
  "what asks by %s goes to the gate without a mark, and is refused with the gate away",
  async (_who, rules) => {
    const held = await answer({ ...rules, info: unmarked() }, EXECUTE);
    assert.equal(held.decision, "continue");
    const away = await answer(
      { ...rules, gate: "away", info: unmarked() },
      EXECUTE
    );
    assert.match(away.reason ?? "", /approval gate is away/u);
  }
);

test("an asks the standing gate would not hold is refused, marked or not", async () => {
  const refused = await answer({ asks: [READS] });
  assert.equal(refused.decision, "deny");
  assert.match(refused.reason ?? "", /approval-gate would not hold it/u);
});

test.each([
  ["a person's read", { classes: chosen(EXECUTE, "reads") }],
  ["an exact read", { reads: [EXECUTE] }],
] satisfies [string, Rules][])(
  "nothing but asks gets past readOnlyOnly: %s still needs the mark",
  async (_what, rules) => {
    const refused = await answer({ ...rules, info: unmarked() }, EXECUTE);
    assert.match(refused.reason ?? "", /mcp::\* is open only when marked/u);
  }
);

test("in mode list nothing changes: the mark decides, whatever reads and asks name", async () => {
  const rules = { asks: [ASKS], mode: "list", reads: [READS] } as const;
  const open = await answer(rules);
  assert.equal(open.decision, "continue");
  const refused = await answer({ ...rules, info: unmarked() }, EXECUTE);
  assert.match(refused.reason ?? "", /mcp::\* is open only when marked/u);
  const unasked = await answer(
    { ...rules, info: unmarked(), readOnlyOnly: [] },
    EXECUTE
  );
  assert.equal(unasked.decision, "continue");
});

/** What agent-guard::functions says of both tools, and how many functions wait for the person. */
const seen = async (rules: Deployment) => {
  const { counted, page } = await run(
    rules,
    Effect.all({
      counted: call(status, {}),
      page: call(functions, { only: "all" }),
    })
  );
  return {
    rows: page.functions.map((row) => [
      row.function_id,
      row.standing,
      row.needs_read_only_mark,
      row.gate_holds,
    ]),
    unclassified: counted.unclassified,
  };
};

test.each([[["mcp::*"]], [[]]])(
  "the list and the count tell what the call does, readOnlyOnly %j: a listed read still needs its mark, an asks the gate",
  async (readOnlyOnly: readonly string[]) => {
    assert.deepEqual(
      await seen({ asks: [ASKS], readOnlyOnly, reads: [READS] }),
      {
        rows: [
          [EXECUTE, "asks", undefined, true],
          [FIND, "reads", true, undefined],
        ],
        unclassified: 0,
      }
    );
  }
);

test("agent-guard::functions says an exact read needs its mark while readOnlyOnly names it, and what nobody named waits", async () => {
  assert.deepEqual(await seen({ reads: [FIND] }), {
    rows: [
      [EXECUTE, "unclassified", undefined, undefined],
      [FIND, "reads", true, undefined],
    ],
    unclassified: 1,
  });
  const exact = await seen({ readOnlyOnly: [], reads: [FIND] });
  assert.deepEqual(exact.rows[1], [FIND, "reads", undefined, undefined]);
  const denied = await seen({ deny: [FIND], reads: [READS] });
  assert.deepEqual(denied.rows[1], [
    FIND,
    "denied_by_list",
    undefined,
    undefined,
  ]);
});

// --- A whole service on `asks` ---------------------------------------------------------------

const NOTION = "mcp::notion-*::*";
const SEARCH = "mcp::notion-work::notion-search";
const MOVE = "mcp::notion-work::notion-move-pages";
const isAsked = (rules: Rules, id: string, worker?: string) => {
  const verdict = at(rules, fn(id, worker));
  return verdict.decision === "continue" && verdict.asks;
};

test("a whole service on asks covers its accounts' tools, and nothing else mcp-client or anyone registers", () => {
  assert.ok(isAsked({ asks: [NOTION] }, MOVE));
  assert.ok(isAsked({ asks: [NOTION] }, "mcp::notion-main-2::added_later"));
  for (const id of [
    "mcp::notion-x::ui::read",
    "mcp::notion-x::resources::read",
    "mcp::notion-x::resources::list",
    "mcp::notion-x::prompts::weekly",
    "mcp::notion-x::instructions",
    "mcp::notion::notion-search",
    "mcp::notion-::notion-search",
    "mcp::linear-work::notion-search",
  ]) {
    assert.equal(at({ asks: [NOTION] }, fn(id)).basis, "unclassified", id);
  }
  assert.equal(
    at({ asks: [NOTION] }, fn(MOVE, "helper")).basis,
    "unclassified"
  );
});

test("a whole service in reads opens nothing, nor does it in trustedMcpServers", () => {
  assert.equal(at({ reads: [NOTION] }, fn(SEARCH)).basis, "unclassified");
  assert.ok(!trustsServer([NOTION], "notion-work"));
});

test("deny, the person, a named asks and a named read each come before a whole service on asks", () => {
  const asks = [NOTION];
  assert.equal(at({ asks, deny: [MOVE] }, fn(MOVE)).basis, "list");
  assert.ok(isAsked({ asks, deny: [MOVE] }, SEARCH));
  const never = at({ asks, classes: chosen(MOVE, "never") }, fn(MOVE));
  assert.deepEqual([never.decision, never.basis], ["deny", "person"]);
  for (const read of ["mcp::notion-*::notion-search", SEARCH]) {
    assert.ok(!isAsked({ asks, reads: [read] }, SEARCH), read);
    assert.ok(isAsked({ asks: [...asks, read], reads: [read] }, SEARCH), read);
  }
});

test("a reviewed worker's marks come after a whole service on asks", () => {
  const read = {
    ...fn(MOVE),
    marks: { calledBy: false, onBehalf: undefined, readOnly: true },
  };
  const verdict = decide(
    {
      asks: [NOTION],
      classes: new Map(),
      deny: [],
      mode: "default_deny",
      reads: [],
      registry: registryOf(read),
      reviewedWorkers: ["mcp-client"],
      unlimitedHarnesses: [],
      limitedNever: [],
      limitedToTurns: [],
      personAnyHarness: [],
      personChats: [],
      personHarnesses: [],
      personTurns: [],
    },
    { functionId: MOVE, namespace: "default" }
  );
  assert.ok(verdict.decision === "continue" && verdict.asks);
});

const notion = {
  asks: [NOTION],
  held: [SEARCH, MOVE],
  reads: ["mcp::notion-*::notion-search"],
  registered: [SEARCH, MOVE],
  trusted: ["notion-*"],
};
const says = (server: string, tool: string, readOnlyHint?: boolean) =>
  Ref.makeUnsafe<Info | undefined>(
    described(
      server,
      tool,
      readOnlyHint === undefined ? undefined : { readOnlyHint }
    )
  );

test("a tool nobody named on a service that asks goes to the gate without a mark, and is refused while the gate is away or would not hold it", async () => {
  const info = says("notion-work", "notion-move-pages");
  const held = await answer({ ...notion, info }, MOVE);
  assert.equal(held.decision, "continue");
  const away = await answer({ ...notion, gate: "away", info }, MOVE);
  assert.match(away.reason ?? "", /approval gate is away/u);
  const unheld = await answer({ ...notion, held: [], info }, MOVE);
  assert.match(unheld.reason ?? "", /approval-gate would not hold it/u);
});

test("a named read on a service that asks opens by its mark, and without it is refused, not asked about", async () => {
  // With the gate away, so that only a read could go on.
  const open = await answer(
    {
      ...notion,
      gate: "away",
      info: says("notion-work", "notion-search", true),
    },
    SEARCH
  );
  assert.equal(open.decision, "continue");
  const refused = await answer(
    { ...notion, info: says("notion-work", "notion-search", false) },
    SEARCH
  );
  assert.match(refused.reason ?? "", /open only when marked read-only/u);
});

test("a mark opens no tool that is on no list, and one on asks is asked about although it is marked", async () => {
  const id = "mcp::kernel-main::web_search";
  const kernel = {
    held: [id],
    info: says("kernel-main", "web_search", true),
    registered: [id],
    trusted: ["kernel-*"],
  };
  const unlisted = await answer(kernel, id);
  assert.match(unlisted.reason ?? "", /is not open to agents now/u);
  const asks = ["mcp::kernel-*::web_search"];
  const held = await answer({ ...kernel, asks }, id);
  assert.equal(held.decision, "continue");
  const away = await answer({ ...kernel, asks, gate: "away" }, id);
  assert.match(away.reason ?? "", /approval gate is away/u);
});

test("the list and the count follow the same order", async () => {
  const instructions = "mcp::notion-work::instructions";
  assert.deepEqual(
    await seen({ ...notion, registered: [instructions, SEARCH, MOVE] }),
    {
      rows: [
        [instructions, "unclassified", undefined, undefined],
        [MOVE, "asks", undefined, true],
        [SEARCH, "reads", true, undefined],
      ],
      unclassified: 1,
    }
  );
});

// --- The person's choices, the namespace, the standing yes and agent-guard::functions in both modes ----------

test("a never holds whichever version or worker registers the tool now, against a read for every account", () => {
  for (const reads of [[READS], [FIND]]) {
    for (const lapsed of [
      chosen(FIND, "never", "0.2.4"),
      chosen(FIND, "never", "0.2.5", "helper"),
      chosen(FIND, "never", SEVERAL_VERSIONS),
    ]) {
      const verdict = at({ classes: lapsed, reads }, fn(FIND));
      assert.deepEqual([verdict.decision, verdict.basis], ["deny", "person"]);
    }
  }
  const mixed = { ...fn(FIND), version: SEVERAL_VERSIONS };
  const never = at({ classes: chosen(FIND, "never"), reads: [READS] }, mixed);
  assert.equal(never.basis, "person");
  // A choice that opens something still lapses.
  for (const cls of ["reads", "asks"] as const) {
    const lapsed = at({ classes: chosen(FIND, cls, "0.2.4") }, fn(FIND));
    assert.equal(lapsed.basis, "unclassified");
  }
});

test("a lapsed read of the person's falls back to the definition's entry, which needs the mark", async () => {
  const info = says("sentry-work", "find_projects");
  const rules = { info, readOnlyOnly: [], reads: [READS] };
  const held = await answer({ ...rules, classes: chosen(FIND, "reads") });
  assert.equal(held.decision, "continue");
  const lapsed = await answer({
    ...rules,
    classes: chosen(FIND, "reads", "0.2.4"),
  });
  assert.match(lapsed.reason ?? "", /open only when marked read-only/u);
});

test("reviewing mcp-client opens no tool, marked by its server or not", async () => {
  const marks = [marked, described("sentry-work", "find_projects")];
  const answers = await Promise.all(
    ["mcp-client", "mcp-client@0.2.5"].flatMap((name) =>
      marks.map(
        async (said) =>
          await answer({
            info: Ref.makeUnsafe<Info | undefined>(said),
            reviewed: [name],
          })
      )
    )
  );
  for (const { decision, reason } of answers) {
    assert.equal(decision, "deny");
    assert.match(reason ?? "", /a write without a mark/u);
  }
});

/** What a call in laptop and one in default get, with the tool registered in both. */
const both = async (here: Info, there: Info) => {
  const answers = await run(
    {
      inLaptop: { ...there, namespace: "laptop" },
      info: Ref.makeUnsafe<Info | undefined>(here),
      reads: [READS],
    },
    Effect.all([asked(FIND, "laptop"), asked(FIND)])
  );
  return answers.map(({ decision }) => decision);
};

test("the same id in two namespaces is judged by the registration the call names", async () => {
  const plain = described("sentry-work", "find_projects");
  assert.deepEqual(await both(plain, marked), ["continue", "deny"]);
  assert.deepEqual(await both(marked, plain), ["deny", "continue"]);
});

test("an unmarked tool on asks runs on the person's Approve always for it in this chat", async () => {
  const rules = { asks: [ASKS], info: unmarked() };
  const approved = await answer({ ...rules, approved: [EXECUTE] }, EXECUTE);
  assert.equal(approved.decision, "continue");
});

/** Which of its rows say that a call still needs a mark. */
const flags = async (deployment: Deployment) => {
  const { rows } = await seen(deployment);
  return rows.map(([id, , needs]) => [id, needs]);
};

test("in mode list agent-guard::functions says what the call needs there: a mark where readOnlyOnly names it, whatever reads and asks say", async () => {
  const rules = { asks: [ASKS], mode: "list", reads: [READS] } as const;
  assert.deepEqual(await flags(rules), [
    [EXECUTE, true],
    [FIND, true],
  ]);
  assert.deepEqual(await flags({ mode: "list" }), [
    [EXECUTE, true],
    [FIND, true],
  ]);
  assert.deepEqual(await flags({ ...rules, readOnlyOnly: [] }), [
    [EXECUTE, undefined],
    [FIND, undefined],
  ]);
  assert.deepEqual(await flags({ ...rules, deny: [EXECUTE] }), [
    [EXECUTE, undefined],
    [FIND, true],
  ]);
});

test("agent-guard::functions shows a never made for another version as what holds, not as an earlier choice", async () => {
  const { functions: rows } = await run(
    { classes: chosen(FIND, "never", "0.2.4"), reads: [READS] },
    call(functions, { only: "all" })
  );
  const row = rows.find(({ function_id }) => function_id === FIND);
  assert.deepEqual(
    [row?.standing, row?.decided_by, row?.earlier_choice],
    ["never", "person", undefined]
  );
});

test("a read for every account stays a read with mcp-client reviewed, and a change does not", async () => {
  const rules = {
    changesNeedGate: true,
    gate: "away",
    reviewed: ["mcp-client"],
  } as const;
  // The mark is checked at the call, so the read needs no gate; without the mark it is refused.
  const read = await answer({ ...rules, reads: [READS] });
  assert.equal(read.decision, "continue");
  const info = says("sentry-work", "find_projects", false);
  const refused = await answer({ ...rules, info, reads: [READS] });
  assert.match(refused.reason ?? "", /open only when marked read-only/u);
  // An exact id of a reviewed worker without its own mark is a change, and what asks still asks.
  const exact = await answer({ ...rules, reads: [FIND] });
  assert.match(exact.reason ?? "", /approval gate is away/u);
  const asks = { asks: [ASKS], info: unmarked() };
  const unheld = await answer({ ...rules, ...asks }, EXECUTE);
  assert.match(unheld.reason ?? "", /approval gate is away/u);
  const held = await answer({ ...rules, ...asks, gate: "standing" }, EXECUTE);
  assert.equal(held.decision, "continue");
});

test("what says who calls it is refused in both modes, and no mark is asked for it", async () => {
  const lists = await Promise.all(
    (["list", "default_deny"] as const).map(
      async (mode) => await seen({ calledBy: [FIND], mode, reads: [READS] })
    )
  );
  for (const { rows } of lists) {
    assert.deepEqual(rows[1], [FIND, "never", undefined, undefined]);
  }
  const refused = await answer({ calledBy: [FIND], mode: "list" });
  assert.match(refused.reason ?? "", /its worker says who calls it/u);
});

test("a function registered with a star in its id is no exact read or asks, and deny still names it", async () => {
  const id = "mcp::sentry-*::find";
  for (const list of [[id], [`default/${id}`]]) {
    const other = fn(id, "helper");
    assert.equal(at({ reads: list }, other).basis, "unclassified");
    assert.equal(at({ asks: list }, other).basis, "unclassified");
    assert.equal(at({ deny: list, reads: list }, other).basis, "list");
  }
  for (const { reason } of await Promise.all(
    [["mcp::*"], []].map(
      async (readOnlyOnly) =>
        await answer({ readOnlyOnly, reads: [id], registered: [id] }, id)
    )
  )) {
    assert.match(reason ?? "", /is not open to agents now/u);
  }
});
