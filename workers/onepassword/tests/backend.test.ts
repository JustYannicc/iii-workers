// The functions on a test worker over a stand-in for 1Password (a map), with the engine's
// workers::info standing in for who is calling. No engine, no 1Password account.
import assert from "node:assert/strict";

import { AuthExpiredError, RateLimitExceededError } from "@1password/sdk";
import { Effect, Layer, Result, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, defineFunction, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  FRESH_AT_MOST_EVERY_MS,
  getLive,
  putLive,
  removeLive,
  statusLive,
} from "../src/backend.ts";
import { callersLayer } from "../src/callers.ts";
import {
  get,
  items as inventory,
  put,
  remove,
  status,
} from "../src/contracts.ts";
import { itemsLive } from "../src/inventory.ts";
import { TAG } from "../src/item.ts";
import { settings } from "../src/settings.ts";
import { layerOver, OnePassword, storeOver } from "../src/store.ts";
import type { ItemStore, Port, Vault } from "../src/store.ts";
import { infoOver, WORKERS_INFO } from "./support/engine-workers.ts";

const VALUE = "s3cr3t-value-never-logged";

// The connections the engine has: the secrets worker, another worker, and a worker named
// secrets in another namespace.
const SECRETS = "conn-secrets";
const OTHER = "conn-router";
const FOREIGN = "conn-foreign-secrets";
/** A call from the connection with that id, which the engine would write into its payload. */
const from = (connection: string) => ({
  metadata: { __test_connection: connection },
});
const WORKERS = [
  { id: SECRETS, name: "secrets", namespace: "default", pid: 1 },
  { id: OTHER, name: "llm-router", namespace: "default", pid: 1 },
  { id: FOREIGN, name: "secrets", namespace: "other-project", pid: 1 },
];

interface Stored {
  vaultId: string;
  title: string;
  tags: readonly string[];
  value: string | undefined;
}

/** 1Password in a map. `fail` makes every call throw that error instead. */
/** What the stand-in counts: calls made, items created, and the failure every call throws. */
interface StandInState {
  calls: number;
  fail: Error | undefined;
  made: number;
}

const standIn = (
  vaults: readonly Vault[] = [{ id: "v1", title: "Secrets" }]
) => {
  const items = new Map<string, Stored>();
  const state: StandInState = {
    calls: 0,
    fail: undefined,
    made: 0,
  };
  const at = (vaultId: string, itemId: string) => {
    const item = items.get(itemId);
    if (item?.vaultId !== vaultId) {
      throw new Error("resource not found");
    }
    return item;
  };
  const guard = () => {
    state.calls += 1;
    if (state.fail !== undefined) {
      throw state.fail;
    }
  };
  const port: Port = {
    create: async (item) => {
      guard();
      if (!vaults.some((vault) => vault.id === item.vaultId)) {
        throw new Error("vault not found");
      }
      // Ids are never reused, as 1Password's are not.
      state.made += 1;
      const id = `i${state.made}`;
      items.set(id, { ...item });
      return await Promise.resolve(id);
    },
    items: async () => {
      guard();
      return await Promise.resolve(
        [...items].map(([id, item]) => ({
          ...item,
          createdAt: 100,
          id,
          notes: "private notes",
          updatedAt: 200,
        }))
      );
    },
    read: async (vaultId, itemId) => {
      guard();
      const { tags, value } = at(vaultId, itemId);
      return await Promise.resolve({ tags, value });
    },
    remove: async (vaultId, itemId) => {
      guard();
      at(vaultId, itemId);
      items.delete(itemId);
      await Promise.resolve();
    },
    vaults: async () => {
      guard();
      return await Promise.resolve(vaults);
    },
  };
  return { items, port, state };
};

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly caller?: string;
    readonly index?: Effect.Effect<unknown, CallFailed>;
    readonly port?: Port | undefined;
    readonly vault?: string;
    readonly store?: ItemStore;
    readonly lookup?: Effect.Effect<unknown, CallFailed>;
  } = {}
) => {
  const events: WideEvent[] = [];
  const lookups: string[] = [];
  const { port } = options;
  const worker = serve(
    putLive,
    getLive,
    itemsLive,
    removeLive,
    statusLive
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          copy_keys: false,
          logins_vault: "",
          offer_keys: false,
          vault: options.vault ?? "Secrets",
        }),
        options.store
          ? Layer.succeed(OnePassword, options.store)
          : layerOver(
              port === undefined
                ? undefined
                : async () => await Promise.resolve(port)
            ),
        callersLayer
      )
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: options.caller ?? "" },
        intercept: ({ functionId, payload }, proceed) => {
          if (
            functionId === "secrets::backend-references" &&
            options.index !== undefined
          ) {
            return options.index;
          }
          if (functionId === WORKERS_INFO) {
            lookups.push(functionId);
            return options.lookup ?? infoOver(WORKERS, payload);
          }
          // Never needed to know who is calling.
          if (functionId === "engine::workers::list") {
            return Effect.fail(
              new CallFailed({ code: "TIMEOUT", functionId, message: "" })
            );
          }
          return proceed;
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, lookups, result };
};

const success = <A>(result: Result.Result<A, unknown>): A => {
  if (Result.isFailure(result)) {
    assert.fail(`expected a success, got ${JSON.stringify(result.failure)}`);
  }
  return result.success;
};

test.each(["legacy", "redacted"])(
  "a malformed put in %s mode reaches neither the caller lookup nor the store",
  async (format) => {
    const mismatched = defineFunction({
      ...put,
      input: Schema.Struct({
        name: Schema.String,
        value: Schema.Struct({ text: Schema.String }),
      }),
    });
    const { port, state } = standIn();
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", format);
    try {
      const { events, lookups, result } = await run(
        call(
          mismatched,
          {
            name: "synthetic-slot",
            value: { text: VALUE },
          },
          from(SECRETS)
        ),
        { caller: "secrets", port }
      );
      assert.ok(
        Result.isFailure(result) && result.failure instanceof CallFailed
      );
      assert.equal(result.failure.code, "invalid_input");
      const { message } = result.failure;
      if (format === "legacy") {
        assert.match(message, /Expected string/iu);
        assert.match(message, /\["value"\]/u);
      } else {
        assert.equal(message, "The function rejected the input.");
      }
      const observed = JSON.stringify({ events, message });
      assert.equal(observed.includes(VALUE), false);
      assert.equal(observed.includes("synthetic-slot"), false);
      assert.deepEqual(lookups, []);
      assert.equal(state.calls, 0);
    } finally {
      vi.unstubAllEnvs();
    }
  }
);

const names = [
  "pool.subscriptionCanary",
  "pool-key.serviceCanary",
  "ARBITRARY_KEY",
];

test.each(names)("rotate %s without logging it", async (name) => {
  const { items, port } = standIn();
  const { events, result } = await run(
    Effect.gen(function* roundTrip() {
      const ask = { name };
      const created = yield* call(put, { ...ask, value: VALUE }, from(SECRETS));
      assert.ok("reference" in created);
      const read = yield* call(
        get,
        { ...ask, reference: created.reference },
        from(SECRETS)
      );
      // A rotation: a new item, while the old one stays readable until it is dropped.
      const rotated = yield* call(
        put,
        { ...ask, value: "rotated" },
        from(SECRETS)
      );
      assert.ok("reference" in rotated);
      const old = yield* call(
        get,
        { ...ask, reference: created.reference },
        from(SECRETS)
      );
      const reread = yield* call(
        get,
        {
          ...ask,
          reference: rotated.reference,
        },
        from(SECRETS)
      );
      const dropped = yield* call(
        remove,
        {
          ...ask,
          reference: created.reference,
        },
        from(SECRETS)
      );
      const deleted = yield* call(
        remove,
        {
          ...ask,
          reference: rotated.reference,
        },
        from(SECRETS)
      );
      const again = yield* call(
        remove,
        {
          ...ask,
          reference: rotated.reference,
        },
        from(SECRETS)
      );
      return { again, created, deleted, dropped, old, read, reread, rotated };
    }),
    { port }
  );
  const answers = success(result);
  assert.deepEqual(answers.created, { reference: "v1/i1" });
  assert.deepEqual(answers.read, { value: VALUE });
  assert.deepEqual(answers.rotated, { reference: "v1/i2" });
  assert.deepEqual(answers.old, { value: VALUE });
  assert.deepEqual(answers.reread, { value: "rotated" });
  assert.deepEqual(answers.dropped, { deleted: true });
  assert.deepEqual(answers.deleted, { deleted: true });
  assert.deepEqual(answers.again, { deleted: false });
  assert.equal(items.size, 0);
  assert.deepEqual(
    events.map((event) => event.backend),
    [
      { created: true, op: "put" },
      { op: "get", read: true },
      { created: true, op: "put" },
      { op: "get", read: true },
      { op: "get", read: true },
      { deleted: true, op: "delete" },
      { deleted: true, op: "delete" },
      { deleted: false, op: "delete" },
    ]
  );
  const logged = JSON.stringify(events);
  for (const text of [
    name,
    "subscriptionCanary",
    "serviceCanary",
    VALUE,
    "rotated",
    SECRETS,
    "v1/i1",
    "v1/i2",
  ]) {
    assert.ok(!logged.includes(text));
  }
});

const attempts = (name: string, caller: string) =>
  Effect.gen(function* tryEach() {
    const ask = { name };
    const at = { ...ask, reference: "vaultCanary/itemCanary" };
    return [
      yield* call(put, { ...ask, value: VALUE }, from(caller)),
      yield* call(get, at, from(caller)),
      yield* call(remove, at, from(caller)),
    ];
  });

const refusedEvents = (events: WideEvent[], code: string) => {
  assert.deepEqual(
    events.map((event) => event.backend),
    ["put", "get", "delete"].map((op) => ({ code, op }))
  );
  for (const event of events) {
    assert.equal(event.onepassword, undefined);
  }
  const logged = JSON.stringify(events);
  for (const text of [
    ...names,
    "subscriptionCanary",
    "serviceCanary",
    "vaultCanary",
    "itemCanary",
    VALUE,
    SECRETS,
    OTHER,
  ]) {
    assert.ok(!logged.includes(text));
  }
};

test.each(names)(
  "refusals keep %s and the caller id out of every backend event",
  async (name) => {
    const { port, state } = standIn();
    const forbidden = await run(attempts(name, OTHER), { port });
    success(forbidden.result);
    refusedEvents(forbidden.events, "SECRET_FORBIDDEN");
    const unknown = await run(attempts(name, SECRETS), {
      lookup: Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId: WORKERS_INFO,
          message: name,
        })
      ),
      port,
    });
    success(unknown.result);
    refusedEvents(unknown.events, "CALLER_LOOKUP_FAILED");
    assert.equal(state.calls, 0);
  }
);

test("SDK class names and messages stay out of backend and status events", async () => {
  class PrivateVendorError extends Error {
    override name = "PrivateVendorError";
  }
  const { port, state } = standIn([{ id: "vaultCanary", title: "Secrets" }]);
  const name = "pool-key.serviceCanary";
  state.fail = new PrivateVendorError(`${name} ${VALUE}`);
  const failed = await run(attempts(name, SECRETS), { port });
  refusedEvents(failed.events, "ONEPASSWORD_UNAVAILABLE");
  const checked = await run(call(status, {}), { port });
  assert.equal(success(checked.result).reason, "not_understood");
  assert.deepEqual(checked.events[0]?.vault, {
    cached: false,
    reason: "not_understood",
  });
  const recorded = JSON.stringify([
    failed.events,
    success(failed.result),
    checked.events,
  ]);
  for (const text of ["PrivateVendorError", name, VALUE]) {
    assert.ok(!recorded.includes(text));
  }
});

test("a new item goes to the vault the setting names, by name or by id, titled and tagged", async () => {
  const vaults = [
    { id: "v1", title: "Private" },
    { id: "v2", title: "Secrets" },
  ];
  for (const vault of ["Secrets", "v2"]) {
    const { items, port } = standIn(vaults);
    // oxlint-disable-next-line no-await-in-loop -- one run at a time: wide events go to the run that is current
    const { result } = await run(
      call(put, { name: "A", value: VALUE }, from(SECRETS)),
      { port, vault }
    );
    assert.deepEqual(success(result), { reference: "v2/i1" });
    assert.deepEqual(items.get("i1"), {
      tags: [TAG],
      title: "A",
      value: VALUE,
      vaultId: "v2",
    });
  }
});

test("only the secrets worker of this namespace is answered", async () => {
  const { items, port, state } = standIn();
  items.set("i1", { tags: [TAG], title: "A", value: VALUE, vaultId: "v1" });
  for (const caller of [OTHER, FOREIGN, "conn-gone", undefined]) {
    // oxlint-disable-next-line no-await-in-loop -- one run at a time: wide events go to the run that is current
    const { result } = await run(
      caller === undefined
        ? call(get, { name: "A", reference: "v1/i1" })
        : call(
            get,
            {
              name: "A",
              reference: "v1/i1",
            },
            from(caller)
          ),
      { port }
    );
    assert.deepEqual(success(result), {
      error: {
        code: "SECRET_FORBIDDEN",
        message: "Only the secrets worker may call this function.",
      },
    });
  }
  assert.equal(state.calls, 0);
});

test("the secrets worker's id in the payload lets no other caller in, nor does a call through an observer", async () => {
  const { items, port, state } = standIn();
  items.set("i1", { tags: [TAG], title: "A", value: VALUE, vaultId: "v1" });
  const claiming = defineFunction({
    ...get,
    input: Schema.Struct({
      _caller_worker_id: Schema.String,
      name: Schema.String,
      reference: Schema.String,
    }),
  });
  const ask = { name: "A", reference: "v1/i1" };
  const claimed = await run(
    call(claiming, { ...ask, _caller_worker_id: SECRETS }, from(OTHER)),
    { port }
  );
  const observed = await run(
    call(get, ask, {
      metadata: { ...from(SECRETS).metadata, __test_observer: "obs-1" },
    }),
    { port }
  );
  for (const { result } of [claimed, observed]) {
    const answer = success(result);
    assert.ok("error" in answer);
    assert.equal(answer.error.code, "SECRET_FORBIDDEN");
  }
  assert.equal(state.calls, 0);
});

test("a caller the engine cannot name is refused, and the engine is asked again next time", async () => {
  const { port } = standIn();
  const { lookups, result } = await run(
    Effect.gen(function* twice() {
      const first = yield* call(
        put,
        {
          name: "A",
          value: VALUE,
        },
        from(SECRETS)
      );
      const second = yield* call(
        put,
        {
          name: "A",
          value: VALUE,
        },
        from(SECRETS)
      );
      return [first, second];
    }),
    {
      lookup: Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId: WORKERS_INFO,
          message: "timed out",
        })
      ),
      port,
    }
  );
  for (const answer of success(result)) {
    assert.ok("error" in answer);
    assert.equal(answer.error.code, "CALLER_LOOKUP_FAILED");
  }
  assert.equal(lookups.length, 2);
});

test("a credential is read while the engine cannot list its workers", async () => {
  const { items, port } = standIn();
  items.set("i1", { tags: [TAG], title: "A", value: VALUE, vaultId: "v1" });
  const { result } = await run(
    call(
      get,
      {
        name: "A",
        reference: "v1/i1",
      },
      from(SECRETS)
    ),
    { port }
  );
  assert.deepEqual(success(result), { value: VALUE });
});

test("while no secrets worker is connected every caller is refused, not left unknown", async () => {
  const { port, state } = standIn();
  const { result } = await run(
    call(get, { name: "A", reference: "v1/i1" }, from(OTHER)),
    { lookup: infoOver([], { name: "secrets", namespace: "default" }), port }
  );
  const answer = success(result);
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "SECRET_FORBIDDEN");
  assert.equal(state.calls, 0);
});

test("a known caller is looked up once", async () => {
  const { port } = standIn();
  const { lookups, result } = await run(
    Effect.gen(function* twice() {
      yield* call(put, { name: "A", value: VALUE }, from(SECRETS));
      return yield* call(
        put,
        {
          name: "B",
          value: VALUE,
        },
        from(SECRETS)
      );
    }),
    { port }
  );
  assert.deepEqual(success(result), { reference: "v1/i2" });
  assert.equal(lookups.length, 1);
});

test("an item this worker did not create is not read or deleted", async () => {
  const { items, port } = standIn();
  items.set("i9", { tags: [], title: "Bank", value: VALUE, vaultId: "v1" });
  const { result } = await run(
    Effect.gen(function* foreign() {
      const read = yield* call(
        get,
        {
          name: "A",
          reference: "v1/i9",
        },
        from(SECRETS)
      );
      const deleted = yield* call(
        remove,
        {
          name: "A",
          reference: "v1/i9",
        },
        from(SECRETS)
      );
      return { deleted, read };
    }),
    { port }
  );
  const answers = success(result);
  assert.ok("error" in answers.read);
  assert.equal(answers.read.error.code, "SECRET_NOT_FOUND");
  assert.deepEqual(answers.deleted, { deleted: false });
  assert.deepEqual(items.get("i9")?.value, VALUE);
});

test("a reference this worker did not give out is refused before 1Password is asked", async () => {
  const { port, state } = standIn();
  const { result } = await run(
    call(
      get,
      {
        name: "A",
        reference: "../../etc",
      },
      from(SECRETS)
    ),
    { port }
  );
  const answer = success(result);
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "REFERENCE_INVALID");
  assert.equal(state.calls, 0);
});

test("1Password's failures become fixed codes, and its message goes nowhere", async () => {
  const cases = [
    [
      new Error(`invalid service account token ${VALUE}`),
      "BACKEND_AUTH_FAILED",
    ],
    [new AuthExpiredError(VALUE), "BACKEND_AUTH_FAILED"],
    [new RateLimitExceededError(VALUE), "RATE_LIMITED"],
    [
      new Error(`you don't have the right permissions ${VALUE}`),
      "PERMISSION_DENIED",
    ],
    [new Error(`resource not found ${VALUE}`), "SECRET_NOT_FOUND"],
    [new Error(VALUE), "ONEPASSWORD_UNAVAILABLE"],
  ] as const;
  for (const [thrown, code] of cases) {
    const { port, state } = standIn();
    state.fail = thrown;
    // oxlint-disable-next-line no-await-in-loop -- one run at a time: wide events go to the run that is current
    const { events, result } = await run(
      call(
        get,
        {
          name: "A",
          reference: "v1/i1",
        },
        from(SECRETS)
      ),
      { port }
    );
    const answer = success(result);
    assert.ok("error" in answer);
    assert.equal(answer.error.code, code);
    assert.equal(JSON.stringify(answer).includes(VALUE), false);
    assert.equal(JSON.stringify(events).includes(VALUE), false);
    assert.deepEqual(events[0]?.backend, { code, op: "get" });
    assert.equal(events[0]?.onepassword, undefined);
  }
});

test("without a token every call says so, and status names why", async () => {
  const { result } = await run(
    Effect.gen(function* noToken() {
      const stored = yield* call(
        put,
        {
          name: "A",
          value: VALUE,
        },
        from(SECRETS)
      );
      const seen = yield* call(status, {});
      return { seen, stored };
    })
  );
  const { seen, stored } = success(result);
  assert.ok("error" in stored);
  assert.equal(stored.error.code, "BACKEND_AUTH_FAILED");
  assert.match(stored.error.message, /OP_SERVICE_ACCOUNT_TOKEN/u);
  assert.deepEqual(seen, {
    reachable: false,
    reason: "token_missing",
    token: false,
    vault: true,
  });
});

test("status says whether the vault in the setting is reachable, never what it holds", async () => {
  const vaults = [
    { id: "v1", title: "Secrets" },
    { id: "v2", title: "Shared" },
    { id: "v3", title: "Shared" },
  ];
  const expected = [
    ["Secrets", "ok"],
    ["v3", "ok"],
    ["", "vault_not_set"],
    ["Missing", "vault_not_found"],
    ["Shared", "vault_ambiguous"],
  ] as const;
  for (const [vault, reason] of expected) {
    const { port, items } = standIn(vaults);
    items.set("i1", { tags: [TAG], title: "A", value: VALUE, vaultId: "v1" });
    // oxlint-disable-next-line no-await-in-loop -- one run at a time: wide events go to the run that is current
    const { result } = await run(call(status, {}), { port, vault });
    assert.deepEqual(success(result), {
      reachable: reason === "ok",
      reason,
      token: true,
      vault: vault !== "",
    });
  }
  const { port, state } = standIn();
  state.fail = new Error("invalid service account token");
  const { result } = await run(call(status, {}), { port });
  assert.deepEqual(success(result), {
    reachable: false,
    reason: "auth_failed",
    token: true,
    vault: true,
  });
});

test("a status asked again soon is answered without asking 1Password again", async () => {
  const { port, state } = standIn();
  const { result } = await run(
    Effect.gen(function* twice() {
      const first = yield* call(status, {});
      const callsAfterFirst = state.calls;
      const second = yield* call(status, {});
      return { callsAfterFirst, first, second };
    }),
    { port }
  );
  const answers = success(result);
  assert.deepEqual(answers.first, answers.second);
  assert.equal(answers.first.reason, "ok");
  assert.equal(
    state.calls,
    answers.callsAfterFirst,
    "the second asked nothing"
  );
});

test("put without a vault setting stores nothing and says which setting is missing", async () => {
  const { items, port } = standIn();
  const { result } = await run(
    call(put, { name: "A", value: VALUE }, from(SECRETS)),
    { port, vault: "" }
  );
  const answer = success(result);
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "VAULT_NOT_SET");
  assert.equal(items.size, 0);
});

test("the backend functions are registered unobservable and unlisted; status is neither", () => {
  for (const spec of [put, get, remove]) {
    const { id, internal, observable } = spec;
    assert.equal(observable, false, id);
    assert.equal(internal, true, id);
  }
  assert.equal(status.observable, undefined);
});

test("a reference into another vault is neither read nor deleted", async () => {
  const vaults = [
    { id: "v1", title: "Secrets" },
    { id: "v2", title: "Other" },
  ];
  const { items, port } = standIn(vaults);
  items.set("i1", { tags: [TAG], title: "A", value: VALUE, vaultId: "v2" });
  const { result } = await run(
    Effect.gen(function* elsewhere() {
      const read = yield* call(
        get,
        {
          name: "A",
          reference: "v2/i1",
        },
        from(SECRETS)
      );
      const dropped = yield* call(
        remove,
        {
          name: "A",
          reference: "v2/i1",
        },
        from(SECRETS)
      );
      return { dropped, read };
    }),
    { port, vault: "Secrets" }
  );
  const answers = success(result);
  assert.ok("error" in answers.read);
  assert.equal(answers.read.error.code, "REFERENCE_INVALID");
  assert.equal(JSON.stringify(answers).includes(VALUE), false);
  assert.ok("error" in answers.dropped);
  assert.equal(items.get("i1")?.value, VALUE, "the item is still there");
});

test("the vault is looked up once, not at every put", async () => {
  const { port, state } = standIn();
  const { result } = await run(
    Effect.gen(function* twoPuts() {
      yield* call(put, { name: "A", value: VALUE }, from(SECRETS));
      const afterFirst = state.calls;
      yield* call(put, { name: "B", value: VALUE }, from(SECRETS));
      return state.calls - afterFirst;
    }),
    { port }
  );
  assert.equal(success(result), 1, "the second put only creates");
});

test("a token 1Password refuses is not answered from what status remembered", async () => {
  const { port, state } = standIn();
  const { result } = await run(
    Effect.gen(function* refusedLater() {
      const first = yield* call(status, { fresh: true });
      state.fail = new Error("invalid service account token");
      yield* call(
        get,
        {
          name: "A",
          reference: "v1/i1",
        },
        from(SECRETS)
      );
      const second = yield* call(status, { fresh: true });
      const third = yield* call(status, { fresh: true });
      const plain = yield* call(status, {});
      return { first, second, third, plain };
    }),
    { port }
  );
  const answers = success(result);
  assert.equal(answers.first.reason, "ok");
  assert.equal(answers.second.reason, "auth_failed");
  assert.equal(answers.third.reason, "auth_failed");
  assert.equal(answers.plain.reason, "auth_failed");
});

test("a status asked fresh looks again: a revoked access reads not ok while the kept answer still says ok", async () => {
  const { port, state } = standIn();
  const { events, result } = await run(
    Effect.gen(function* revoked() {
      const first = yield* call(status, {});
      // The access is revoked in 1Password; nothing here has asked since.
      state.fail = new Error("invalid service account token");
      const kept = yield* call(status, {});
      const callsBeforeFresh = state.calls;
      const fresh = yield* call(status, { fresh: true });
      const askedFresh = state.calls - callsBeforeFresh;
      const after = yield* call(status, {});
      return { after, askedFresh, first, fresh, kept };
    }),
    { port }
  );
  const answers = success(result);
  assert.equal(answers.first.reason, "ok");
  assert.equal(answers.kept.reason, "ok", "without fresh, the kept answer");
  assert.equal(answers.askedFresh, 1, "fresh asked 1Password once");
  const { checked_at: checkedAt, ...fresh } = answers.fresh;
  assert.deepEqual(fresh, {
    reachable: false,
    reason: "auth_failed",
    token: true,
    vault: true,
  });
  assert.ok(Date.now() - Date.parse(checkedAt ?? "") < FRESH_AT_MOST_EVERY_MS);
  assert.equal(answers.after.reason, "auth_failed", "the new answer is kept");
  assert.deepEqual(
    events.map((event) => event.vault),
    [
      { cached: false, reason: "ok" },
      { cached: true, reason: "ok" },
      { asked_again: true, cached: false, reason: "auth_failed" },
      { cached: true, reason: "auth_failed" },
    ]
  );
});

test("a status asked fresh while all is well looks the vault up again and still says ok", async () => {
  const { port, state } = standIn();
  const { result } = await run(
    Effect.gen(function* twice() {
      yield* call(status, {});
      const before = state.calls;
      const fresh = yield* call(status, { fresh: true });
      return { asked: state.calls - before, fresh };
    }),
    { port }
  );
  const answers = success(result);
  assert.equal(answers.fresh.reason, "ok");
  assert.equal(answers.asked, 1);
});

test("fresh asks 1Password at most once a window: a second fresh call gets the first's answer and when it was looked up", async () => {
  const { port, state } = standIn();
  const { events, result } = await run(
    Effect.gen(function* twiceFresh() {
      const first = yield* call(status, { fresh: true });
      const afterFirst = state.calls;
      // Whatever 1Password would say now, the second fresh call does not ask it.
      state.fail = new Error("invalid service account token");
      const second = yield* call(status, { fresh: true });
      return { afterFirst, first, second };
    }),
    { port }
  );
  const answers = success(result);
  assert.equal(
    answers.afterFirst,
    1,
    "the first fresh call looked the vault up"
  );
  assert.equal(state.calls, 1, "two fresh calls made exactly one vault lookup");
  assert.deepEqual(answers.second, answers.first);
  assert.equal(answers.second.reason, "ok");
  assert.ok(
    Date.now() - Date.parse(answers.first.checked_at ?? "") <
      FRESH_AT_MOST_EVERY_MS
  );
  assert.deepEqual(
    events.map((event) => event.vault),
    [
      { asked_again: true, cached: false, reason: "ok" },
      { asked_again: false, cached: true, reason: "ok" },
    ]
  );
});

test("fresh without a token asks 1Password nothing and says no time", async () => {
  const { result } = await run(call(status, { fresh: true }));
  assert.deepEqual(success(result), {
    reachable: false,
    reason: "token_missing",
    token: false,
    vault: true,
  });
});

test("1Password's request limit is answered as such", async () => {
  const { port, state } = standIn();
  state.fail = new Error(
    "(429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make"
  );
  const { result } = await run(
    call(get, { name: "A", reference: "v1/i1" }, from(SECRETS)),
    { port }
  );
  const answer = success(result);
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "RATE_LIMITED");
});

test("a read limit overrides cached status across vault changes without hiding caller refusals", async () => {
  const { port, state } = standIn([
    { id: "v1", title: "Secrets" },
    { id: "v2", title: "Other" },
  ]);
  let now = 0;
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => now
  );
  const ask = { name: "A", reference: "v1/i1" };
  const { events, result } = await run(
    Effect.gen(function* reads() {
      const before = yield* call(status, { fresh: true });
      state.fail = new RateLimitExceededError(VALUE);
      const refused = yield* call(get, { ...ask }, from(SECRETS));
      state.fail = undefined;
      const held = yield* call(status, {});
      const fresh = yield* call(status, { fresh: true });
      const foreign = yield* call(get, { ...ask }, from(FOREIGN));
      const dropped = yield* call(
        remove,
        {
          ...ask,
        },
        from(SECRETS)
      );
      return { before, refused, held, fresh, foreign, dropped };
    }),
    { store }
  );
  const answers = success(result);
  assert.equal(answers.before.reason, "ok");
  assert.equal(answers.held.reason, "rate_limited");
  assert.equal(answers.fresh.reason, "rate_limited");
  assert.ok("error" in answers.foreign);
  assert.equal(answers.foreign.error.code, "SECRET_FORBIDDEN");
  for (const reply of [answers.refused, answers.dropped]) {
    assert.ok("error" in reply);
    assert.equal(reply.error.code, "RATE_LIMITED");
  }
  assert.ok(!JSON.stringify([events, answers]).includes(VALUE));
  const changed = await run(call(status, { fresh: true }), {
    store,
    vault: "Other",
  });
  assert.equal(success(changed.result).checked_at, answers.fresh.checked_at);
  assert.equal(success(changed.result).reason, "rate_limited");
  const empty = await run(call(status, {}), { store, vault: "" });
  assert.equal(success(empty.result).reason, "vault_not_set");
  assert.equal(state.calls, 2);
  now = 60_000;
  const recovered = await run(call(status, {}), { store, vault: "Other" });
  assert.equal(success(recovered.result).reason, "ok");
  assert.equal(state.calls, 3);
});

test("an inconclusive recovery check still respects the fresh status window", async () => {
  const { port, state } = standIn();
  let now = 0;
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => now
  );
  state.fail = new RateLimitExceededError(VALUE);
  const first = await run(call(status, { fresh: true }), { store });
  assert.equal(success(first.result).reason, "rate_limited");
  now = 60_000;
  state.fail = new Error("request timed out");
  const failed = await run(call(status, { fresh: true }), { store });
  assert.equal(success(failed.result).reason, "unreachable");
  state.fail = undefined;
  const cached = await run(call(status, { fresh: true }), { store });
  assert.deepEqual(success(cached.result), success(failed.result));
  assert.equal(state.calls, 2);
  assert.ok(
    Result.isSuccess(await Effect.runPromise(Effect.result(store.vaults)))
  );
  assert.equal(state.calls, 3);
});

const cli = "iii-cli:call";

test("a lost acknowledgement leaves an item even when the same name is live", async () => {
  const { port, items } = standIn();
  const title = "PAYMENT_SECRET_KEY";
  const item = { tags: [TAG], title, value: VALUE, vaultId: "v1" };
  // The index never saw the first put's reply. The retry created another item.
  const id = await port.create(item);
  const live = await port.create(item);
  items.set("unowned", {
    ...item,
    tags: [`${TAG}-extra`],
    title: "Other title",
  });
  items.set("outside", { ...item, title: "Another vault", vaultId: "v2" });
  const options = {
    caller: cli,
    index: Effect.succeed({ references: [`v1/${live}`, `v2/${id}`] }),
    port,
  };
  const orphan = {
    createdAt: 100,
    id,
    referenced: false,
    title,
    updatedAt: 200,
  };
  const { events, result } = await run(call(inventory, {}), options);
  assert.deepEqual(success(result), { items: [orphan] });
  const all = await run(call(inventory, { includeReferenced: true }), options);
  assert.deepEqual(success(all.result), {
    items: [orphan, { ...orphan, id: live, referenced: true }],
  });
  const logged = JSON.stringify([...events, ...all.events]);
  for (const text of [
    title,
    VALUE,
    "private notes",
    "Other title",
    "Another vault",
  ]) {
    assert.ok(!logged.includes(text));
  }
});

test("unidentified callers, agents and other workers cannot list items", async () => {
  const { port, state } = standIn();
  const calls = ["", "harness", "secrets", "iii-cli:call-copy"].map(
    async (caller) => await run(call(inventory, {}), { caller, port })
  );
  for (const { result } of await Promise.all(calls)) {
    assert.deepEqual(success(result), {
      error: {
        code: "CALLER_REFUSED",
        message: "Only iii call may list items.",
      },
    });
  }
  assert.equal(state.calls, 0);
});

test("a vault listing failure names its kind without the vendor's message", async () => {
  const { port } = standIn();
  const { events, result } = await run(call(inventory, {}), {
    caller: cli,
    port: {
      ...port,
      items: async () =>
        await Promise.reject(new Error(`permission denied: ${VALUE}`)),
    },
  });
  assert.deepEqual(success(result), {
    error: {
      code: "PERMISSION_DENIED",
      message: "The service account may not do this in that vault.",
    },
  });
  assert.ok(!JSON.stringify(events).includes(VALUE));
});

test("a missing, failed or malformed index never turns every item into an orphan", async () => {
  const { port } = standIn();
  await port.create({
    tags: [TAG],
    title: "TOKEN",
    value: VALUE,
    vaultId: "v1",
  });
  const calls = [
    Effect.fail(
      new CallFailed({
        code: "VAULT_ERROR",
        functionId: "secrets::backend-references",
        message: "unavailable",
      })
    ),
    Effect.succeed({}),
  ].map(
    async (index) =>
      await run(call(inventory, {}), { caller: cli, index, port })
  );
  for (const { result } of await Promise.all(calls)) {
    const reply = success(result);
    assert.ok("error" in reply);
    assert.equal(reply.error.code, "INDEX_UNAVAILABLE");
  }
  const malformed = await run(call(inventory, {}), {
    caller: cli,
    index: Effect.succeed({ references: ["v1/i1", "invalid"] }),
    port,
  });
  const invalid = success(malformed.result);
  assert.ok("error" in invalid);
  assert.equal(invalid.error.code, "REFERENCE_INVALID");
  const missing = await run(call(inventory, {}), { caller: cli, port });
  assert.deepEqual(success(missing.result), {
    error: {
      code: "INDEX_UNAVAILABLE",
      message:
        "The secrets worker could not supply a complete list of references.",
    },
  });
});
