// The functions on a test worker over a stand-in for 1Password (a map), with the engine's
// workers::list standing in for who is calling. No engine, no 1Password account.
import assert from "node:assert/strict";

import { AuthExpiredError, RateLimitExceededError } from "@1password/sdk";
import { Effect, Layer, Result } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  FRESH_AT_MOST_EVERY_MS,
  getLive,
  putLive,
  removeLive,
  statusLive,
  TAG,
} from "../src/backend.ts";
import { callersLayer } from "../src/callers.ts";
import {
  get,
  items as inventory,
  put,
  remove,
  removeOrphan,
  status,
} from "../src/contracts.ts";
import { itemsLive, removeOrphanLive } from "../src/inventory.ts";
import { settings } from "../src/settings.ts";
import { layerOver } from "../src/store.ts";
import type { Port, Vault } from "../src/store.ts";

const VALUE = "s3cr3t-value-never-logged";

// The connections the engine lists: the secrets worker, another worker, and a worker named
// secrets in another namespace.
const SECRETS = "conn-secrets";
const OTHER = "conn-router";
const FOREIGN = "conn-foreign-secrets";
const WORKERS = {
  workers: [
    { id: SECRETS, name: "secrets", namespace: "default" },
    { id: OTHER, name: "llm-router", namespace: "default" },
    { id: FOREIGN, name: "secrets", namespace: "other-project" },
  ],
};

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
    readonly age?: number;
    readonly index?: Effect.Effect<unknown, CallFailed>;
    readonly port?: Port | undefined;
    readonly vault?: string;
    readonly listing?: Effect.Effect<unknown, CallFailed>;
  } = {}
) => {
  const events: WideEvent[] = [];
  const listed: string[] = [];
  const { port } = options;
  const worker = serve(
    putLive,
    getLive,
    itemsLive,
    removeOrphanLive,
    removeLive,
    statusLive
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          vault: options.vault ?? "Secrets",
          orphanAgeHours: options.age ?? 24,
        }),
        layerOver(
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
        intercept: ({ functionId }, proceed) => {
          if (
            functionId === "secrets::backend-references" &&
            options.index !== undefined
          ) {
            return options.index;
          }
          if (functionId === "engine::workers::list") {
            listed.push(functionId);
            return options.listing ?? Effect.succeed(WORKERS);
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
  return { events, listed, result };
};

const success = <A>(result: Result.Result<A, unknown>): A => {
  if (Result.isFailure(result)) {
    assert.fail(`expected a success, got ${JSON.stringify(result.failure)}`);
  }
  return result.success;
};

const names = [
  "pool.subscriptionCanary",
  "pool-key.serviceCanary",
  "ARBITRARY_KEY",
];

test.each(names)("rotate %s without logging it", async (name) => {
  const { items, port } = standIn();
  const { events, result } = await run(
    Effect.gen(function* roundTrip() {
      const ask = { _caller_worker_id: SECRETS, name };
      const created = yield* call(put, { ...ask, value: VALUE });
      assert.ok("reference" in created);
      const read = yield* call(get, { ...ask, reference: created.reference });
      // A rotation: a new item, while the old one stays readable until it is dropped.
      const rotated = yield* call(put, { ...ask, value: "rotated" });
      assert.ok("reference" in rotated);
      const old = yield* call(get, { ...ask, reference: created.reference });
      const reread = yield* call(get, {
        ...ask,
        reference: rotated.reference,
      });
      const dropped = yield* call(remove, {
        ...ask,
        reference: created.reference,
      });
      const deleted = yield* call(remove, {
        ...ask,
        reference: rotated.reference,
      });
      const again = yield* call(remove, {
        ...ask,
        reference: rotated.reference,
      });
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
    events.map((event) => event.secret),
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
    const ask = { _caller_worker_id: caller, name };
    const at = { ...ask, reference: "vaultCanary/itemCanary" };
    return [
      yield* call(put, { ...ask, value: VALUE }),
      yield* call(get, at),
      yield* call(remove, at),
    ];
  });

const refusedEvents = (events: WideEvent[], code: string) => {
  assert.deepEqual(
    events.map((event) => event.secret),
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
      listing: Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId: "engine::workers::list",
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
  assert.equal(success(checked.result).reason, "unreachable");
  assert.deepEqual(checked.events[0]?.vault, {
    cached: false,
    reason: "unreachable",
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
      call(put, { _caller_worker_id: SECRETS, name: "A", value: VALUE }),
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
        : call(get, {
            _caller_worker_id: caller,
            name: "A",
            reference: "v1/i1",
          }),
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

test("a caller the engine cannot name is refused, and its listing is asked again next time", async () => {
  const { port } = standIn();
  const { listed, result } = await run(
    Effect.gen(function* twice() {
      const first = yield* call(put, {
        _caller_worker_id: SECRETS,
        name: "A",
        value: VALUE,
      });
      const second = yield* call(put, {
        _caller_worker_id: SECRETS,
        name: "A",
        value: VALUE,
      });
      return [first, second];
    }),
    {
      listing: Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId: "engine::workers::list",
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
  assert.equal(listed.length, 2);
});

test("a known caller is looked up once", async () => {
  const { port } = standIn();
  const { listed, result } = await run(
    Effect.gen(function* twice() {
      yield* call(put, { _caller_worker_id: SECRETS, name: "A", value: VALUE });
      return yield* call(put, {
        _caller_worker_id: SECRETS,
        name: "B",
        value: VALUE,
      });
    }),
    { port }
  );
  assert.deepEqual(success(result), { reference: "v1/i2" });
  assert.equal(listed.length, 1);
});

test("an item this worker did not create is not read or deleted", async () => {
  const { items, port } = standIn();
  items.set("i9", { tags: [], title: "Bank", value: VALUE, vaultId: "v1" });
  const { result } = await run(
    Effect.gen(function* foreign() {
      const read = yield* call(get, {
        _caller_worker_id: SECRETS,
        name: "A",
        reference: "v1/i9",
      });
      const deleted = yield* call(remove, {
        _caller_worker_id: SECRETS,
        name: "A",
        reference: "v1/i9",
      });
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
    call(get, {
      _caller_worker_id: SECRETS,
      name: "A",
      reference: "../../etc",
    }),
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
      call(get, {
        _caller_worker_id: SECRETS,
        name: "A",
        reference: "v1/i1",
      }),
      { port }
    );
    const answer = success(result);
    assert.ok("error" in answer);
    assert.equal(answer.error.code, code);
    assert.equal(JSON.stringify(answer).includes(VALUE), false);
    assert.equal(JSON.stringify(events).includes(VALUE), false);
    assert.deepEqual(events[0]?.secret, { code, op: "get" });
    assert.equal(events[0]?.onepassword, undefined);
  }
});

test("without a token every call says so, and status names why", async () => {
  const { result } = await run(
    Effect.gen(function* noToken() {
      const stored = yield* call(put, {
        _caller_worker_id: SECRETS,
        name: "A",
        value: VALUE,
      });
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
    call(put, { _caller_worker_id: SECRETS, name: "A", value: VALUE }),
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
      const read = yield* call(get, {
        _caller_worker_id: SECRETS,
        name: "A",
        reference: "v2/i1",
      });
      const dropped = yield* call(remove, {
        _caller_worker_id: SECRETS,
        name: "A",
        reference: "v2/i1",
      });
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
      yield* call(put, { _caller_worker_id: SECRETS, name: "A", value: VALUE });
      const afterFirst = state.calls;
      yield* call(put, { _caller_worker_id: SECRETS, name: "B", value: VALUE });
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
      yield* call(get, {
        _caller_worker_id: SECRETS,
        name: "A",
        reference: "v1/i1",
      });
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
    call(get, { _caller_worker_id: SECRETS, name: "A", reference: "v1/i1" }),
    { port }
  );
  const answer = success(result);
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "RATE_LIMITED");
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
        message: "Only the console and iii call may list items.",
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

const page = "browser:tab";
const unused = Effect.succeed({ references: [] });
const owned = { tags: [TAG], title: "SAME_NAME", value: VALUE, vaultId: "v1" };
const none = { count: 0, ids: [] };

test("the console removes one exact id, never its live namesake, and a retry does nothing", async () => {
  const { items, port } = standIn();
  items.set("old", owned);
  items.set("live", owned);
  const { events, result } = await run(
    Effect.gen(function* clean() {
      const removed = yield* call(removeOrphan, { id: "old" });
      const again = yield* call(removeOrphan, { id: "old" });
      const kept = yield* call(removeOrphan, { id: "live" });
      return { removed, again, kept };
    }),
    {
      caller: page,
      index: Effect.succeed({ references: ["v1/live", "v2/old"] }),
      port,
    }
  );
  assert.deepEqual(success(result), {
    removed: { count: 1, ids: ["old"] },
    again: none,
    kept: none,
  });
  assert.deepEqual([...items.keys()], ["live"]);
  for (const text of [owned.title, VALUE, "private notes"]) {
    assert.ok(!JSON.stringify(events).includes(text));
  }
});

test("a new reference after listing saves the item", async () => {
  const { items, port } = standIn();
  items.set("old", owned);
  const reads: string[] = [];
  const { result } = await run(
    Effect.gen(function* stale() {
      const list = yield* call(inventory, {});
      assert.ok("items" in list && list.items.length === 1);
      return yield* call(removeOrphan, { id: "old" });
    }),
    {
      caller: page,
      index: Effect.sync(() => {
        reads.push("index");
        return { references: reads.length > 2 ? ["v1/old"] : [] };
      }),
      port: {
        ...port,
        items: async (vault) => {
          reads.push("vault");
          return await port.items(vault);
        },
      },
    }
  );
  assert.deepEqual(success(result), none);
  assert.deepEqual(reads, ["vault", "index", "vault", "index"]);
  assert.ok(items.has("old"));
});

test("a deleted marker, a foreign vault, a different case and missing items all leave the vault alone", async () => {
  const { items, port } = standIn();
  items.set("gone", { ...owned, tags: [`${TAG}-extra`] });
  items.set("outside", { ...owned, vaultId: "v2" });
  items.set("MixedCase", owned);
  const results = await Promise.all(
    ["gone", "outside", "mixedcase", "absent"].map(
      async (id) =>
        await run(call(removeOrphan, { id }), {
          caller: page,
          port,
          index: unused,
        })
    )
  );
  for (const { result } of results) {
    assert.deepEqual(success(result), none);
  }
  assert.equal(items.size, 3);
});

test("patterns, all, blank and padded ids never reach a vault", async () => {
  const { port, state } = standIn();
  const results = await Promise.all(
    ["*", "all", "ALL", "a?", "", " i1", "v1/i1", "i1,i2", "i1\n"].map(
      async (id) =>
        await run(call(removeOrphan, { id }), {
          caller: page,
          port,
          index: unused,
        })
    )
  );
  for (const { result } of results) {
    assert.ok(Result.isFailure(result));
  }
  assert.equal(state.calls, 0);
});

test("only the console or secrets with an exact identity in this namespace can remove", async () => {
  const { items, port, state } = standIn();
  items.set("old", owned);
  const denied = [
    ...["", "browser:", cli, "harness", "connect", "secrets "].map(
      (caller) => ({ caller, id: SECRETS })
    ),
    { caller: "secrets", id: FOREIGN },
    { caller: "secrets", id: OTHER },
    { caller: "secrets", id: "missing" },
    { caller: "secrets", id: "padded" },
    { caller: "secrets", id: "unknown" },
  ];
  const listing = Effect.succeed({
    workers: [
      ...WORKERS.workers,
      { id: "padded", name: "secrets ", namespace: "default" },
      { id: "unknown", name: "secrets" },
    ],
  });
  const results = await Promise.all(
    denied.map(
      async ({ caller, id }) =>
        await run(call(removeOrphan, { id: "old", _caller_worker_id: id }), {
          caller,
          port,
          index: unused,
          listing,
        })
    )
  );
  for (const { result } of results) {
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure.code, "CALLER_REFUSED");
  }
  assert.equal(state.calls, 0);
  const { result } = await run(
    call(removeOrphan, { id: "old", _caller_worker_id: SECRETS }),
    { caller: "secrets", port, index: unused }
  );
  assert.deepEqual(success(result), { count: 1, ids: ["old"] });
  assert.equal(items.size, 0);
});

test("the worker enforces the configured age when a caller skips the listing", async () => {
  const { items, port } = standIn();
  items.set("old", owned);
  const createdAt = Date.now() - 2 * 3_600_000;
  const options = {
    caller: page,
    index: unused,
    port: {
      ...port,
      items: async (vault: string) => {
        const rows = await port.items(vault);
        return rows.map((row) => ({ ...row, createdAt }));
      },
    },
  };
  const initial = await run(call(inventory, {}), options);
  const listed = success(initial.result);
  assert.ok("items" in listed);
  assert.equal(listed.items[0]?.removableAt, createdAt + 86_400_000);
  const held = await run(call(removeOrphan, { id: "old" }), options);
  assert.deepEqual(success(held.result), none);
  assert.ok(items.has("old"));
  const allowed = await run(call(removeOrphan, { id: "old" }), {
    ...options,
    age: 1,
  });
  assert.deepEqual(success(allowed.result), { count: 1, ids: ["old"] });
});

test("a malformed or unavailable index and a conflicting write fail without a blind retry", async () => {
  const { items, port } = standIn();
  items.set("old", owned);
  let removalAttempts = 0;
  const conflicting = {
    ...port,
    remove: async () => {
      removalAttempts += 1;
      await Promise.reject(new Error(`data conflict: ${VALUE}`));
    },
  };
  const results = await Promise.all(
    [
      Effect.succeed({ references: ["v2/other", "invalid"] }),
      Effect.succeed({}),
      Effect.fail(
        new CallFailed({
          code: "VAULT_ERROR",
          functionId: "secrets::backend-references",
          message: VALUE,
        })
      ),
      unused,
    ].map(
      async (index) =>
        await run(call(removeOrphan, { id: "old" }), {
          caller: page,
          port: conflicting,
          index,
        })
    )
  );
  for (const { events, result } of results) {
    assert.ok(Result.isFailure(result));
    assert.ok(!JSON.stringify([events, result]).includes(VALUE));
  }
  assert.equal(removalAttempts, 1);
  assert.ok(items.has("old"));
});
