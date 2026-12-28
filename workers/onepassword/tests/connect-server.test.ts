// The worker over a stand-in Connect server: what it asks, how it waits out the server's lag, what
// it says when the server refuses, fails or is not there, and that no value or token gets out.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  ConfigProvider,
  Effect,
  Exit,
  Fiber,
  Layer,
  Redacted,
  Result,
  Schema,
  Scope,
} from "effect";
import { constVoid } from "effect/Function";
import type { WideEvent } from "evlog";
import type { IIIWorker } from "iii-effect";
import { call, defineFunction, serve, testLayer } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { layer as access } from "../src/access.ts";
import { getLive, putLive, removeLive, statusLive } from "../src/backend.ts";
import { callersLayer } from "../src/callers.ts";
import { connectServerAddress } from "../src/connect-http.ts";
import { connectServerStore, TIMES } from "../src/connect-server.ts";
import { get, items, put, remove, status } from "../src/contracts.ts";
import { itemsLive } from "../src/inventory.ts";
import { FIELD, NOTES, TAG } from "../src/item.ts";
import { settings } from "../src/settings.ts";
import type { ItemStore, StoreFailed } from "../src/store.ts";
import {
  connectServer,
  SERVER_WORDS,
  TOKEN,
  VAULT,
} from "./support/connect-server.ts";
import type { Instead } from "./support/connect-server.ts";
import { infoOver, WORKERS_INFO } from "./support/engine-workers.ts";

const VALUE = "s3cr3t-value-canary";
const SERVICE_TOKEN = "ops_service-token-canary";
const SECRETS = "conn-secrets";
/** A call from the connection with that id, which the engine would write into its payload. */
const from = (connection: string) => ({
  metadata: { __test_connection: connection },
});
/** A port nothing listens on: reserved, and never handed out. */
const NOWHERE = "http://127.0.0.1:1";
/** The real times, with short pauses: only how long the tests take depends on them. */
const QUICK = { ...TIMES, again: 5, look: 5 };
/** For what must run out of time. */
const SHORT = { ...QUICK, answer: 60, cleanUp: 60, create: 60, least: 0 };

const started = async (options?: { readonly behind?: number }) => {
  const server = await connectServer(options);
  onTestFinished(server.stop);
  return server;
};

/** The wall clock alone in this test's hands: how to let time pass. */
const passingTime = () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  };
};

const env = (values: Readonly<Record<string, string>>) =>
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: values }));

/** The wide event of removing an item whose create was refused, once it ends. */
const cleanUp = () => {
  const ended = Promise.withResolvers<WideEvent>();
  return {
    ended: Effect.promise(async () => await ended.promise),
    layer: testLayer({
      name: manifest.name,
      onEvent: (event) => {
        if (JSON.stringify(event).includes("clean-up")) {
          ended.resolve(event);
        }
      },
    }),
  };
};

/** Says that an item may be left, and nothing of which. */
const saysLeft = (event: WideEvent) => {
  const line = JSON.stringify(event);
  assert.match(line, /onepassword::items lists it/u);
  for (const text of ["item1", "NAME_CANARY", VALUE, TOKEN, VAULT]) {
    assert.equal(line.includes(text), false);
  }
};

/** Uses a store over the Connect server at `host`, until `work` is done with it. */
const using = async <A>(
  host: string,
  work: (store: ItemStore) => Effect.Effect<A, StoreFailed>,
  {
    log = cleanUp().layer,
    times = QUICK,
    token = TOKEN,
  }: {
    readonly log?: ReturnType<typeof testLayer>;
    readonly times?: typeof TIMES;
    readonly token?: string;
  } = {}
) =>
  await Effect.runPromise(
    connectServerStore(host, times).pipe(
      Effect.flatMap(work),
      Effect.result,
      Effect.scoped,
      Effect.provide(Layer.merge(env({ OP_CONNECT_TOKEN: token }), log))
    )
  );

const secret = (title: string) => ({
  tags: [TAG],
  title,
  value: Redacted.make(VALUE),
  vaultId: VAULT,
});

const ok = <A>(result: Result.Result<A, StoreFailed>) => {
  assert.ok(Result.isSuccess(result), JSON.stringify(result));
  return result.success;
};
const kindOf = (result: Result.Result<unknown, StoreFailed>) => {
  assert.ok(Result.isFailure(result), JSON.stringify(result));
  return result.failure.kind;
};

test("a secret is made, listed, read and deleted as the Password item the SDK would have made", async () => {
  const server = await started();
  const done = ok(
    await using(server.host, (store) =>
      Effect.gen(function* each() {
        const vaults = yield* store.vaults;
        const id = yield* store.create(secret("A"));
        const listed = yield* store.items(VAULT);
        const read = yield* store.read(VAULT, id);
        yield* store.remove(VAULT, id);
        return { id, listed, read, vaults };
      })
    )
  );
  assert.deepEqual(done.vaults, [{ id: VAULT, title: "Secrets" }]);
  assert.deepEqual(done.listed, [
    {
      createdAt: Date.UTC(2026, 11, 22, 8),
      id: done.id,
      tags: [TAG],
      title: "A",
      updatedAt: Date.UTC(2026, 11, 22, 8, 0, 1),
      vaultId: VAULT,
    },
  ]);
  assert.deepEqual(done.read.tags, [TAG]);
  assert.equal(
    done.read.value.pipe((value) => JSON.stringify(value)).includes(VALUE),
    false
  );
  assert.deepEqual(server.items.get(done.id)?.item, {
    category: "PASSWORD",
    fields: [
      {
        id: FIELD,
        label: FIELD,
        purpose: "PASSWORD",
        type: "CONCEALED",
        value: VALUE,
      },
      {
        id: "notesPlain",
        label: "notesPlain",
        purpose: "NOTES",
        type: "STRING",
        value: NOTES,
      },
    ],
    tags: [TAG],
    title: "A",
    vault: { id: VAULT },
  });
  const at = `/v1/vaults/${VAULT}/items`;
  assert.deepEqual(
    server.arrived.map(({ method, path: asked }) => `${method} ${asked}`),
    [
      "GET /v1/vaults",
      `POST ${at}`,
      `GET ${at}/${done.id}`,
      `GET ${at}`,
      `GET ${at}/${done.id}`,
      `DELETE ${at}/${done.id}`,
    ]
  );
  for (const { headers } of server.arrived) {
    assert.equal(headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(headers.traceparent, undefined);
    assert.equal(headers.baggage, undefined);
  }
});

test("a create answers only once its item reads back, however many looks that takes", async () => {
  const server = await started({ behind: 4 });
  const read = ok(
    await using(server.host, (store) =>
      Effect.flatMap(store.create(secret("A")), (id) => store.read(VAULT, id))
    )
  );
  assert.deepEqual(read.tags, [TAG]);
  assert.equal(
    server.arrived.filter(({ method }) => method === "GET").length,
    6
  );
});

test("an item removed here is gone here at once, while the server still answers it", async () => {
  const server = await started();
  const after = ok(
    await using(server.host, (store) =>
      Effect.gen(function* removeThenLook() {
        const id = yield* store.create(secret("A"));
        server.state.behind = 1000;
        yield* store.remove(VAULT, id);
        return {
          again: yield* Effect.result(store.remove(VAULT, id)),
          listed: yield* store.items(VAULT),
          read: yield* Effect.result(store.read(VAULT, id)),
        };
      })
    )
  );
  assert.equal(kindOf(after.read), "not_found");
  assert.equal(kindOf(after.again), "not_found");
  assert.deepEqual(after.listed, []);
});

test("a delete that comes before the server has the new item is sent again until it holds", async () => {
  const server = await started();
  ok(
    await using(server.host, (store) =>
      Effect.gen(function* removeEarly() {
        const id = yield* store.create(secret("A"));
        const made = server.items.get(id);
        assert.ok(made);
        made.behind = 3;
        yield* store.remove(VAULT, id);
      })
    )
  );
  assert.equal(
    server.arrived.filter(({ method }) => method === "DELETE").length,
    4
  );
  assert.ok([...server.items.values()].every(({ deleted }) => deleted));
});

test("a delete of a new item the server never finds is a failure, not a deletion", async () => {
  const server = await started();
  const result = await using(
    server.host,
    (store) =>
      Effect.gen(function* removeNeverFound() {
        const id = yield* store.create(secret("A"));
        const made = server.items.get(id);
        assert.ok(made);
        made.behind = 1_000_000;
        yield* store.remove(VAULT, id);
      }),
    { times: { ...QUICK, answer: 200 } }
  );
  assert.equal(kindOf(result), "connect_server_unreachable");
});

test("an item that does not read back in time is refused, then removed in the background", async () => {
  const server = await started({ behind: 1_000_000 });
  const said = cleanUp();
  const result = await using(
    server.host,
    (store) =>
      Effect.gen(function* refusedThenSynced() {
        const refused = yield* Effect.result(store.create(secret("A")));
        // The server catches up only now, when nobody waits for the item any more.
        const [made] = server.items.values();
        assert.ok(made);
        made.behind = 0;
        const event = yield* said.ended;
        return { event, refused };
      }),
    { log: said.layer, times: { ...SHORT, cleanUp: TIMES.cleanUp } }
  );
  const { event, refused } = ok(result);
  assert.equal(kindOf(refused), "not_synced");
  assert.equal(event.outcome, "success");
  assert.ok([...server.items.values()].every(({ deleted }) => deleted));
});

test("an item that could not be removed again is said, without its id or name", async () => {
  const server = await started({ behind: 1_000_000 });
  const said = cleanUp();
  const event = ok(
    await using(
      server.host,
      (store) =>
        Effect.andThen(
          Effect.result(store.create(secret("NAME_CANARY"))),
          said.ended
        ),
      { log: said.layer, times: SHORT }
    )
  );
  saysLeft(event);
  assert.equal(event.outcome, "failure");
});

test("an item still waited for when the worker stops is said as well", async () => {
  const server = await started({ behind: 1_000_000 });
  const said = cleanUp();
  const waiting = Promise.withResolvers<undefined>();
  server.state.instead = ({ method }) => {
    if (method === "GET") {
      waiting.resolve(undefined);
    }
  };
  const event = await Effect.runPromise(
    Effect.gen(function* stopWhileWaiting() {
      const scope = yield* Scope.make();
      const store = yield* connectServerStore(server.host, {
        ...SHORT,
        create: 200,
      }).pipe(Scope.provide(scope));
      const creating = yield* Effect.forkChild(
        Effect.result(store.create(secret("NAME_CANARY")))
      );
      yield* Effect.promise(async () => {
        await waiting.promise;
      });
      yield* Scope.close(scope, Exit.void);
      assert.equal(kindOf(yield* Fiber.join(creating)), "not_synced");
      return yield* said.ended;
    }).pipe(
      Effect.provide(Layer.merge(env({ OP_CONNECT_TOKEN: TOKEN }), said.layer))
    )
  );
  saysLeft(event);
});

test("an item whose caller is cut off is discarded, and said when the worker stops before that is done", async () => {
  const server = await started({ behind: 1_000_000 });
  const said = cleanUp();
  const waiting = Promise.withResolvers<undefined>();
  server.state.instead = ({ method }) => {
    if (method === "GET") {
      waiting.resolve(undefined);
    }
  };
  const event = await Effect.runPromise(
    Effect.gen(function* cutOff() {
      const scope = yield* Scope.make();
      const store = yield* connectServerStore(server.host, QUICK).pipe(
        Scope.provide(scope)
      );
      const creating = yield* Effect.forkChild(
        store.create(secret("NAME_CANARY"))
      );
      yield* Effect.promise(async () => {
        await waiting.promise;
      });
      // As a worker stops: its calls first, then what they ran on, then the process.
      yield* Fiber.interrupt(creating);
      yield* Scope.close(scope, Exit.void);
      return yield* said.ended;
    }).pipe(
      Effect.provide(Layer.merge(env({ OP_CONNECT_TOKEN: TOKEN }), said.layer))
    )
  );
  saysLeft(event);
});

test("an item whose caller is cut off while it is being made is removed", async () => {
  const server = await started();
  const said = cleanUp();
  const arrived = Promise.withResolvers<undefined>();
  const answer = Promise.withResolvers<undefined>();
  server.state.beforeAnswer = async ({ method }) => {
    if (method === "POST") {
      arrived.resolve(undefined);
      await answer.promise;
    }
  };
  const event = ok(
    await using(
      server.host,
      (store) =>
        Effect.gen(function* cutOffDuringPost() {
          const creating = yield* Effect.forkChild(store.create(secret("A")));
          yield* Effect.promise(async () => {
            await arrived.promise;
          });
          // Asked to stop before the server has answered, so before the item's id is known.
          const stopping = yield* Effect.forkChild(Fiber.interrupt(creating), {
            startImmediately: true,
          });
          answer.resolve(undefined);
          yield* Fiber.join(stopping);
          return yield* said.ended;
        }),
      { log: said.layer }
    )
  );
  assert.equal(event.outcome, "success");
  assert.equal(server.items.size, 1);
  assert.ok([...server.items.values()].every(({ deleted }) => deleted));
});

test("an item whose caller is cut off is removed though it reads back", async () => {
  const server = await started({ behind: 1_000_000 });
  const said = cleanUp();
  const waiting = Promise.withResolvers<undefined>();
  server.state.instead = ({ method }) => {
    if (method === "GET") {
      waiting.resolve(undefined);
    }
  };
  const event = ok(
    await using(
      server.host,
      (store) =>
        Effect.gen(function* cutOffThenShown() {
          const creating = yield* Effect.forkChild(store.create(secret("A")));
          yield* Effect.promise(async () => {
            await waiting.promise;
          });
          yield* Fiber.interrupt(creating);
          for (const item of server.items.values()) {
            item.behind = 0;
          }
          return yield* said.ended;
        }),
      { log: said.layer }
    )
  );
  assert.equal(event.outcome, "success");
  assert.ok([...server.items.values()].every(({ deleted }) => deleted));
});

test("an item gets only what its create left of the time to read back", async () => {
  const server = await started({ behind: 1_000_000 });
  const passes = passingTime();
  server.state.instead = ({ method }) => {
    if (method === "POST") {
      passes(TIMES.create);
    }
  };
  const result = await using(server.host, (store) => store.create(secret("A")));
  assert.equal(kindOf(result), "not_synced");
  assert.ok(server.arrived.filter(({ method }) => method === "GET").length < 2);
});

test.each([
  [401, "auth"],
  [403, "permission"],
] as const)(
  "a read back refused with %i is not asked again, and the item is removed",
  async (code, kind) => {
    const server = await started();
    const said = cleanUp();
    server.state.instead = ({ method }) =>
      method === "GET" ? { status: code } : undefined;
    const { event, refused } = ok(
      await using(
        server.host,
        (store) =>
          Effect.all({
            refused: Effect.result(store.create(secret("A"))),
            // oxlint-disable-next-line sort-keys -- in the order they happen
            event: said.ended,
          }),
        { log: said.layer }
      )
    );
    assert.equal(kindOf(refused), kind);
    assert.equal(event.outcome, "success");
    assert.deepEqual(
      server.arrived.map(({ method }) => method),
      ["POST", "GET", "DELETE"]
    );
  }
);

test("a create does not wait for the one before it to read back", async () => {
  const server = await started({ behind: 1_000_000 });
  let posts = 0;
  server.state.instead = ({ method }) => {
    posts += method === "POST" ? 1 : 0;
    // The first item shows only once the second create has arrived.
    if (posts === 2) {
      server.state.behind = 0;
      for (const item of server.items.values()) {
        item.behind = 0;
      }
    }
  };
  const made = ok(
    await using(server.host, (store) =>
      Effect.all([store.create(secret("A")), store.create(secret("B"))], {
        concurrency: 2,
      })
    )
  );
  assert.equal(new Set(made).size, 2);
});

test("a create whose turn comes too late is not sent, so it leaves nothing", async () => {
  const server = await started();
  server.state.instead = ({ method }) =>
    method === "POST" ? "hang" : undefined;
  const results = ok(
    await using(
      server.host,
      (store) =>
        Effect.all(
          ["A", "B", "C"].map((title) =>
            Effect.result(store.create(secret(title)))
          ),
          { concurrency: 3 }
        ),
      { times: { ...QUICK, create: 200, least: 100 } }
    )
  );
  assert.deepEqual(results.map(kindOf).toSorted(), [
    "create_unconfirmed",
    "other",
    "other",
  ]);
  assert.equal(server.arrived.length, 1);
});

test("a put whose caller took too long to look up is not sent", async () => {
  const server = await started();
  const passes = passingTime();
  const { answer } = await worker(
    { OP_CONNECT_HOST: server.host, OP_CONNECT_TOKEN: TOKEN },
    call(put, { name: "A", value: VALUE }, from(SECRETS)),
    () => {
      passes(TIMES.create - TIMES.least + 1);
    }
  );
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "ONEPASSWORD_UNAVAILABLE");
  assert.equal(server.items.size, 0);
});

test("a put whose vault lookup took too long is not sent", async () => {
  const server = await started();
  const passes = passingTime();
  server.state.instead = ({ path: asked }) => {
    if (asked === "/v1/vaults") {
      passes(TIMES.create - TIMES.least + 1);
    }
  };
  const { answer } = await worker(
    { OP_CONNECT_HOST: server.host, OP_CONNECT_TOKEN: TOKEN },
    call(put, { name: "A", value: VALUE }, from(SECRETS))
  );
  assert.ok("error" in answer);
  assert.equal(answer.error.code, "ONEPASSWORD_UNAVAILABLE");
  assert.equal(server.items.size, 0);
});

const ON_ONE_ITEM = [
  (store: ItemStore) => Effect.asVoid(store.read(VAULT, "item1")),
  (store: ItemStore) => store.remove(VAULT, "item1"),
];

test("something else at the address, answering 404 to everything, never makes an item gone", async () => {
  const server = await started();
  server.state.instead = () => ({ body: "404 page not found", status: 404 });
  for (const operation of [
    (store: ItemStore) => Effect.asVoid(store.vaults),
    ...ON_ONE_ITEM,
  ]) {
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is its own reading
      kindOf(await using(server.host, operation)),
      "connect_server_unreachable"
    );
  }
});

test("an item missing from a vault the server does not show is not gone", async () => {
  const server = await started();
  server.state.instead = ({ path: asked }) =>
    asked === "/v1/vaults"
      ? { body: '[{"id":"another","name":"Other"}]', status: 200 }
      : undefined;
  for (const operation of ON_ONE_ITEM) {
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is its own reading
      kindOf(await using(server.host, operation)),
      "permission"
    );
  }
});

test("an item the server does not have is gone when it shows the vault", async () => {
  const server = await started();
  for (const operation of ON_ONE_ITEM) {
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is its own reading
      kindOf(await using(server.host, operation)),
      "not_found"
    );
  }
});

const UNCLEAR: readonly (readonly [string, Instead])[] = [
  ["500", { status: 500 }],
  ["503", { status: 503 }],
  ["a reset", "reset"],
  ["a cut answer", "cut"],
  ["no answer", "hang"],
  ["an answer that is no JSON", { body: `<${VALUE}>`, status: 200 }],
  ["an answer without an id", { body: `{"value":"${VALUE}"}`, status: 200 }],
];

test.each(UNCLEAR)(
  "%s to a create says an item may have been made, and the create is not sent twice",
  async (_, instead) => {
    const server = await started();
    server.state.instead = ({ method }) =>
      method === "POST" ? instead : undefined;
    // Only the answer that never comes needs a short wait. In a short one, a busy machine may not
    // even have sent the others.
    const result = await using(
      server.host,
      (store) => store.create(secret("A")),
      instead === "hang" ? { times: SHORT } : {}
    );
    assert.equal(kindOf(result), "create_unconfirmed");
    assert.equal(server.arrived.length, 1);
  }
);

test.each(UNCLEAR)(
  "%s to a read is the server's failure",
  async (_, instead) => {
    const server = await started();
    server.state.instead = () => instead;
    for (const read of [
      (store: ItemStore) => Effect.asVoid(store.vaults),
      (store: ItemStore) => Effect.asVoid(store.items(VAULT)),
      (store: ItemStore) => store.remove(VAULT, "item1"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is its own reading
      const result = await using(server.host, read, { times: SHORT });
      // A delete reads nothing from its answer, so only its status and its end count.
      if (Result.isFailure(result)) {
        assert.equal(result.failure.kind, "connect_server_unreachable");
      } else {
        assert.ok(
          Schema.is(Schema.Struct({ status: Schema.Literal(200) }))(instead)
        );
      }
    }
  }
);

test.each([
  [401, "auth"],
  [403, "permission"],
  [429, "rate_limited"],
  [400, "connect_server_unreachable"],
  [302, "connect_server_unreachable"],
] as const)(
  "a %i is %s to a create, a read and a delete",
  async (code, kind) => {
    const server = await started();
    server.state.instead = () => ({ status: code });
    for (const operation of [
      (store: ItemStore) => Effect.asVoid(store.create(secret("A"))),
      (store: ItemStore) => Effect.asVoid(store.read(VAULT, "item1")),
      (store: ItemStore) => store.remove(VAULT, "item1"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is its own reading
      assert.equal(kindOf(await using(server.host, operation)), kind);
    }
    // Refused is refused: nothing is sent again, and no redirect is followed.
    assert.equal(server.arrived.length, 3);
  }
);

test("a read the starting server resets is sent again", async () => {
  const server = await started();
  server.state.instead = () =>
    server.arrived.length < 3 ? "reset" : undefined;
  const vaults = ok(await using(server.host, (store) => store.vaults));
  assert.equal(vaults.length, 1);
  assert.equal(server.arrived.length, 3);
});

test("a server that is not there fails a read, a create and a delete alike", async () => {
  for (const operation of [
    (store: ItemStore) => Effect.asVoid(store.vaults),
    (store: ItemStore) => Effect.asVoid(store.create(secret("A"))),
    (store: ItemStore) => store.remove(VAULT, "item1"),
  ]) {
    assert.equal(
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is its own reading
      kindOf(await using(NOWHERE, operation)),
      "connect_server_unreachable"
    );
  }
});

test("a token no header can carry is refused before anything is sent", async () => {
  const server = await started();
  const result = await using(server.host, (store) => store.vaults, {
    token: "two\u0000parts",
  });
  assert.equal(kindOf(result), "auth");
  assert.equal(server.arrived.length, 0);
});

test("only an origin over https, or over http to this machine, is an address", () => {
  for (const host of [
    "http://127.0.0.1:18480",
    "http://127.0.0.1:18480/",
    " http://localhost:8080 ",
    "http://[::1]:8080",
    "http://127.1.2.3",
    "https://connect.example.com",
  ]) {
    assert.ok(connectServerAddress(host), host);
  }
  for (const host of [
    "http://connect.example.com",
    "http://connect.example.com:8080",
    "http://0.0.0.0:8080",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "http://user:pass@127.0.0.1",
    "http://127.0.0.1/v1",
    "https://connect.example.com/?a=b",
    "127.0.0.1:18480",
    "ftp://127.0.0.1",
    "unix:/run/connect.sock",
    "nonsense",
  ]) {
    assert.equal(connectServerAddress(host), undefined, host);
  }
});

/** The worker's own functions over the store its environment chooses. */
const worker = async <A, E>(
  values: Readonly<Record<string, string>>,
  effect: Effect.Effect<A, E, IIIWorker>,
  onCallerLookup: () => void = constVoid
) => {
  const events: WideEvent[] = [];
  const layer = serve(putLive, getLive, itemsLive, removeLive, statusLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          copy_keys: false,
          logins_vault: "",
          offer_keys: false,
          vault: "Secrets",
        }),
        access(manifest.version),
        callersLayer
      )
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "iii-cli:call" },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId === WORKERS_INFO) {
            onCallerLookup();
            return infoOver(
              [{ id: SECRETS, name: "secrets", namespace: "default", pid: 1 }],
              payload
            );
          }
          return functionId === "secrets::backend-references"
            ? Effect.succeed({ references: [] })
            : proceed;
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provide(env(values))
  );
  const answer = await Effect.runPromise(effect.pipe(Effect.provide(layer)));
  return { answer, events };
};

const everything = Effect.gen(function* callEach() {
  const ask = { name: "NAME_CANARY" };
  const at = { ...ask, reference: `${VAULT}/item1` };
  return {
    put: yield* call(put, { ...ask, value: VALUE }, from(SECRETS)),
    // oxlint-disable-next-line sort-keys -- in the order they are called
    get: yield* call(get, at, from(SECRETS)),
    items: yield* call(items, {}),
    remove: yield* call(remove, at, from(SECRETS)),
    status: yield* call(status, {}),
  };
});

test("through a Connect server the functions answer as before, and status says so", async () => {
  const server = await started({ behind: 1 });
  const { answer, events } = await worker(
    {
      OP_CONNECT_HOST: server.host,
      OP_CONNECT_TOKEN: TOKEN,
      OP_SERVICE_ACCOUNT_TOKEN: SERVICE_TOKEN,
    },
    everything
  );
  assert.deepEqual(answer, {
    get: { value: VALUE },
    items: {
      items: [
        {
          createdAt: Date.UTC(2026, 11, 22, 8),
          id: "item1",
          referenced: false,
          title: "NAME_CANARY",
          updatedAt: Date.UTC(2026, 11, 22, 8, 0, 1),
        },
      ],
    },
    put: { reference: `${VAULT}/item1` },
    remove: { deleted: true },
    status: {
      reachable: true,
      reason: "ok",
      through: "connect_server",
      token: true,
      vault: true,
    },
  });
  const logged = JSON.stringify(events);
  for (const text of [VALUE, TOKEN, SERVICE_TOKEN, "NAME_CANARY", "item1"]) {
    assert.equal(logged.includes(text), false, text);
  }
});

const PLAINLY = "The service account is not used in its place.";

test.each([
  ["nothing answering", NOWHERE, undefined, "connect_server_unreachable"],
  ["500", undefined, 500, "connect_server_unreachable"],
  ["401", undefined, 401, "auth_failed"],
] as const)(
  "with %s, every refusal and status say so and the service account is left alone",
  async (_, elsewhere, code, reason) => {
    const server = await started();
    server.state.instead = () =>
      code === undefined
        ? undefined
        : { body: `${SERVER_WORDS} ${VALUE}`, status: code };
    const { answer, events } = await worker(
      {
        OP_CONNECT_HOST: elsewhere ?? server.host,
        OP_CONNECT_TOKEN: TOKEN,
        OP_SERVICE_ACCOUNT_TOKEN: SERVICE_TOKEN,
      },
      everything
    );
    for (const refused of [
      answer.put,
      answer.get,
      answer.items,
      answer.remove,
    ]) {
      assert.ok("error" in refused);
      assert.match(refused.error.message, /Connect/u);
      assert.ok(refused.error.message.endsWith(PLAINLY));
    }
    assert.deepEqual(answer.status, {
      reachable: false,
      reason,
      through: "connect_server",
      token: true,
      vault: true,
    });
    const said = JSON.stringify({ answer, events });
    for (const text of [
      VALUE,
      TOKEN,
      SERVICE_TOKEN,
      SERVER_WORDS,
      "NAME_CANARY",
      "127.0.0.1",
    ]) {
      assert.equal(said.includes(text), false, text);
    }
  }
);

test("a plain status sees the server stop, and come back, once its 15 seconds are over", async () => {
  const server = await started();
  const passes = passingTime();
  const later = Effect.gen(function* statusLater() {
    passes(16_000);
    return (yield* call(status, {})).reason;
  });
  const { answer } = await worker(
    { OP_CONNECT_HOST: server.host, OP_CONNECT_TOKEN: TOKEN },
    Effect.gen(function* stopAndReturn() {
      const before = yield* later;
      server.state.instead = () => ({ status: 503 });
      const down = yield* later;
      server.state.instead = () => {};
      return [before, down, yield* later];
    })
  );
  assert.deepEqual(answer, ["ok", "connect_server_unreachable", "ok"]);
});

test("a fresh status sees the server stop, and come back, at once", async () => {
  const server = await started();
  const { answer } = await worker(
    { OP_CONNECT_HOST: server.host, OP_CONNECT_TOKEN: TOKEN },
    Effect.gen(function* stopAndReturn() {
      const before = yield* call(status, { fresh: true });
      server.state.instead = () => ({ status: 503 });
      const down = yield* call(status, { fresh: true });
      server.state.instead = () => {};
      const back = yield* call(status, { fresh: true });
      return [before.reason, down.reason, back.reason];
    })
  );
  assert.deepEqual(answer, ["ok", "connect_server_unreachable", "ok"]);
});

test("an address that may not be used, and a missing token, are said and never replaced by the service account", async () => {
  for (const [values, reason] of [
    [
      {
        OP_CONNECT_HOST: "http://connect.example.com",
        OP_CONNECT_TOKEN: TOKEN,
      },
      "connect_server_address_invalid",
    ],
    [{ OP_CONNECT_HOST: NOWHERE }, "token_missing"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one run at a time: wide events go to the run that is current
    const { answer } = await worker(
      { ...values, OP_SERVICE_ACCOUNT_TOKEN: SERVICE_TOKEN },
      everything
    );
    assert.ok("error" in answer.get);
    assert.match(answer.get.error.message, /OP_CONNECT_/u);
    assert.deepEqual(answer.status, {
      reachable: false,
      reason,
      through: "connect_server",
      token: false,
      vault: true,
    });
  }
});

test("the Connect token is read from its file, again on every call", async () => {
  const server = await started();
  const folder = mkdtempSync(path.join(tmpdir(), "connect-token-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const file = path.join(folder, "token");
  const { answer } = await worker(
    { OP_CONNECT_HOST: server.host, OP_CONNECT_TOKEN_FILE: file },
    Effect.gen(function* appearAndChange() {
      const before = yield* call(status, {});
      writeFileSync(file, `${TOKEN}\nignored\n`, { mode: 0o600 });
      const there = yield* call(status, {});
      server.state.token = "second";
      writeFileSync(file, "second\n");
      const replaced = yield* call(status, {});
      return [before.reason, there.reason, replaced.reason];
    })
  );
  assert.deepEqual(answer, ["token_missing", "ok", "ok"]);
});

test.each([
  { OP_CONNECT_TOKEN: TOKEN },
  { OP_CONNECT_HOST: " ", OP_CONNECT_TOKEN: TOKEN },
])(
  "without an OP_CONNECT_HOST nothing goes through a Connect server",
  async (values) => {
    const { answer } = await worker(values, call(status, {}));
    assert.deepEqual(answer, {
      reachable: false,
      reason: "token_missing",
      token: false,
      vault: true,
    });
  }
);

test.each([{ OP_CONNECT_TOKEN: TOKEN }, {}])(
  "the worker starts and registers status and failure-detail with the Connect server unreachable",
  async (token) => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", "redacted");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const detail = defineFunction({
      description: "The worker's own failure-detail route.",
      id: "onepassword::failure-detail",
      input: Schema.Struct({ reference: Schema.String }),
      output: Schema.Unknown,
    });
    const { answer } = await worker(
      { OP_CONNECT_HOST: NOWHERE, ...token },
      Effect.all({
        detail: Effect.flip(call(detail, { reference: "none" })),
        status: call(status, {}),
      })
    );
    assert.equal(answer.status.through, "connect_server");
    // Registered: it answers that it has no such detail, not that there is no such function.
    assert.notEqual(answer.detail.code, "function_not_found");
    assert.doesNotMatch(answer.detail.message, /not registered/u);
  }
);
