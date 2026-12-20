// A service only its own worker reads (auth.read_by: owner) is used only by that worker, on every
// door that sends with its key, renews it or hands it out: connect::request (a download among its
// answers), connect::request-secret, connect::accounts::check, and a delivery to another worker,
// which auth::get_token answers from. Every other caller is refused before any account is read:
// another worker, a call the engine names no worker for, a blank name, and a handler run outside
// any invocation. A service without read_by is used as before, by any caller.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import type { Invocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { configurationGet, configurationList } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { confirmDelivery, deliverAll } from "../src/deliver.ts";
import {
  checkAccountLive,
  requestLive,
  requestSecretLive,
} from "../src/functions.ts";
import { link } from "../src/keys.ts";
import { claim } from "../src/service-owners.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;

const KEY = "hk-the-owners-key-0123456789";
provider.keys.set(KEY, { email: "home@example.com", id: "u-home" });

/** The path whose answer holds key material, sent only through connect::request-secret. */
const SECRET_PATH = "/api/secret";

/** A key service only its own worker reads, at the stand-in, whose worker is named like it. */
const home: Service = {
  api: { base_url: base, secret_answers: [SECRET_PATH] },
  auth: { in: "header", name: "x-api-key", read_by: "owner", type: "api_key" },
  deliver: { secret: "HOME_TOKEN", worker: "slack" },
  id: "home",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Home",
};

/** The same service without read_by: any caller, as before. */
const { auth: _auth, ...rest } = home;
const shared: Service = {
  ...rest,
  auth: { in: "header", name: "x-api-key", type: "api_key" },
};

/** Who asks: its owner, another worker, and callers the engine names no worker for. */
const callers = {
  blank: { function: undefined, invocation: undefined, worker: "" },
  "no caller": undefined,
  "no worker name": {
    function: undefined,
    invocation: undefined,
    worker: undefined,
  },
  other: { function: undefined, invocation: undefined, worker: "gateway" },
  outside: "outside",
  owner: { function: undefined, invocation: undefined, worker: "home" },
} satisfies Record<string, Invocation["caller"] | "outside">;

/** The stock worker the description proposes to hand its key to. */
const SLACK = { function: undefined, invocation: undefined, worker: "slack" };

const as =
  (who: Invocation["caller"] | "outside") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    who === "outside"
      ? effect
      : Effect.provideService(effect, CurrentInvocation, {
          caller: who,
          functionId: "test",
          invocationId: "test",
          within: undefined,
        });

/** The engine's settings, with no entry reading anything: nothing stands in a delivery's way. */
const noSettings = serve(
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

/** A world with `service` described, owned by the worker home, and its key linked as main. */
const world = async (service: Service) => {
  const made = makeWorld({
    deliver_to: { home: ["slack"] },
    owner_reads: ["home"],
  });
  made.secrets.set("HOME_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  const ready = await opened.run(
    Effect.gen(function* describe() {
      yield* services.set(service.id, service);
      yield* claim(service.id).pipe(as(callers.owner));
      // A key already in the store is linked for a key only its owner reads by its owner alone.
      yield* link({
        secret: "secret://HOME_MAIN_KEY",
        service: service.id,
      }).pipe(as(callers.owner));
    })
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  return { made, run: opened.run };
};

/** The tag a call failed with, or "ok". */
const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.match(effect, {
    onFailure: (failed) => failed._tag,
    onSuccess: () => "ok",
  });

/** Each caller's outcome of one door. */
const byCaller = <A, E extends { readonly _tag: string }, R>(
  door: () => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* each() {
    const seen: Record<string, string> = {};
    for (const [name, who] of Object.entries(callers)) {
      seen[name] = yield* outcome(door().pipe(as(who)));
    }
    return seen;
  });

const ONLY_OWNER = {
  blank: "NotOwner",
  "no caller": "NotOwner",
  "no worker name": "NotOwner",
  other: "NotOwner",
  outside: "NotOwner",
  owner: "ok",
};

const ANYONE = {
  blank: "ok",
  "no caller": "ok",
  "no worker name": "ok",
  other: "ok",
  outside: "ok",
  owner: "ok",
};

const plain = () =>
  requestLive.handler({ method: "GET", path: "/api/me", service: "home" });

const download = () =>
  requestLive.handler({
    answer: "base64",
    method: "GET",
    path: "/api/me",
    service: "home",
  });

const check = () => checkAccountLive.handler({ service: "home" });

test("connect::request sends for a service only its owner reads when its owner asks, and for no one else", async () => {
  const { run } = await world(home);
  const before = provider.apiCalls.length;
  const exit = await run(byCaller(plain));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ONLY_OWNER);
  // Only the owner's request reached the service.
  assert.equal(provider.apiCalls.length - before, 1);
});

test("a download is a request: only its owner's goes", async () => {
  const { run } = await world(home);
  const exit = await run(byCaller(download));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ONLY_OWNER);
});

test("connect::request-secret answers a service only its owner reads for its owner alone", async () => {
  const { run } = await world(home);
  const exit = await run(
    byCaller(() =>
      requestSecretLive.handler({
        method: "GET",
        path: SECRET_PATH,
        service: "home",
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ONLY_OWNER);
});

test("connect::accounts::check sends with a key only its owner reads when its owner asks, and for no one else", async () => {
  const { run } = await world(home);
  const before = provider.apiCalls.length;
  const exit = await run(byCaller(check));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ONLY_OWNER);
  assert.equal(provider.apiCalls.length - before, 1);
});

test("a service without read_by is sent for and checked for any caller, as before", async () => {
  const { run } = await world(shared);
  const exit = await run(
    Effect.all({
      check: byCaller(check),
      download: byCaller(download),
      plain: byCaller(plain),
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    check: ANYONE,
    download: ANYONE,
    plain: ANYONE,
  });
});

const TARGET = {
  account: "main",
  secret: "HOME_TOKEN",
  suite: "home",
  worker: "slack",
};

/** Allow the delivery the description proposes, then ask auth::get_token as its reader. */
const deliverAndAsk = Effect.gen(function* deliverAndAsk() {
  const refused = yield* confirmDelivery(
    yield* services.get("home").pipe(Effect.map(Option.getOrThrow)),
    TARGET,
    []
  );
  const token = yield* authGetTokenLive
    .handler({ provider: "home" })
    .pipe(as(SLACK));
  return { refused: Option.getOrUndefined(refused), token };
}).pipe(Effect.provide(noSettings));

test("a key only its owner reads is delivered to no other worker, and auth::get_token hands it to none", async () => {
  const { made, run } = await world(home);
  const exit = await run(deliverAndAsk);
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.refused ?? "", /read by its own worker alone/u);
  assert.equal(made.secrets.has("HOME_TOKEN"), false);
  assert.equal(exit.value.token, null);
});

test("a key without read_by is delivered as the person allows, and read by that worker", async () => {
  const { made, run } = await world(shared);
  const exit = await run(deliverAndAsk);
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.refused, undefined);
  assert.equal(made.secrets.get("HOME_TOKEN"), KEY);
  assert.equal(exit.value.token?.type, "api_key");
});

test("a delivery allowed before its service was read by its owner alone is taken back", async () => {
  const { made, run } = await world(shared);
  const exit = await run(
    Effect.gen(function* moved() {
      const allowed = yield* deliverAndAsk;
      yield* services.set("home", home);
      yield* deliverAll().pipe(Effect.provide(noSettings));
      const after = yield* authGetTokenLive
        .handler({ provider: "home" })
        .pipe(as(SLACK));
      return { after, before: allowed.token };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.before?.type, "api_key");
  assert.equal(made.secrets.has("HOME_TOKEN"), false);
  assert.equal(exit.value.after, null);
});
