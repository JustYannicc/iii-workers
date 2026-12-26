// A service only its own worker reads (auth.read_by: owner) is used only by that worker, on every
// door that sends with its key, renews it or hands it out: connect::request (a download among its
// answers), connect::request-secret, connect::accounts::check, and a delivery to another worker,
// which auth::get_token answers from. Every other caller is refused before any account is read:
// another worker, a call the engine names no worker for, a blank name, and a handler run outside
// any invocation. A service without read_by is sent for by its own worker, by one whoever runs the
// engine lists beside it (CONNECT_SENDERS) and by connect itself, and checked for any caller.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import type { Caller, Invocation, Recognition } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { configurationGet, configurationList } from "../src/callees.ts";
import { CallingWorker, callingWorkerLayer } from "../src/calling-worker.ts";
import type { Service } from "../src/contracts.ts";
import { confirmDelivery, deliverAll } from "../src/deliver.ts";
import { requestExactLive } from "../src/exact-account.ts";
import {
  checkAccountLive,
  requestLive,
  requestSecretLive,
} from "../src/functions.ts";
import { link } from "../src/keys.ts";
import { sendersBeside } from "../src/owner-only.ts";
import { claim, ownerOf, PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive } from "../src/services.ts";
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

/** The same service without read_by: its own worker sends, and any listed beside it. */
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
          recognised: Effect.succeed("recognised" as const),
          within: undefined,
        });

/** The engine's settings, with no entry reading anything: nothing stands in a delivery's way. */
const noSettings = serve(
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

/** A world with `service` described, owned by the worker home, and its key linked as main. */
const world = async (
  service: Service,
  senders: Readonly<Record<string, readonly string[]>> = {}
) => {
  const made = makeWorld({
    senders,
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

/** A test runs a handler outside any invocation as connect itself (harness.ts). */
const OWNER_AND_CONNECT = { ...ONLY_OWNER, outside: "ok" };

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

const exact = () =>
  requestExactLive.handler({
    account: {
      account_id: "none",
      follow_redirects: false,
      host: new URL(base).host,
    },
    path: "/api/me",
    service: "home",
  });

test("a service without read_by is sent for when its own worker asks, and checked for any caller", async () => {
  const { run } = await world(shared);
  const before = provider.apiCalls.length;
  const sent = await run(
    Effect.all({ download: byCaller(download), plain: byCaller(plain) })
  );
  assert.ok(Exit.isSuccess(sent), String(sent));
  assert.deepEqual(sent.value, {
    download: OWNER_AND_CONNECT,
    plain: OWNER_AND_CONNECT,
  });
  // The refused ones never reached the service.
  assert.equal(provider.apiCalls.length - before, 4);
  const checked = await run(byCaller(check));
  assert.ok(Exit.isSuccess(checked), String(checked));
  assert.deepEqual(checked.value, ANYONE);
});

test("a worker listed beside a service sends for that service alone, and gets no key material", async () => {
  const { run } = await world(shared, { home: ["gateway"], other: ["else"] });
  const exit = await run(
    Effect.gen(function* listed() {
      const service = yield* services.get("home");
      const rows = yield* listServicesLive.handler({});
      return {
        beside: yield* sendersBeside(Option.getOrThrow(service)),
        plain: yield* byCaller(plain),
        secret: yield* byCaller(() =>
          requestSecretLive.handler({
            method: "GET",
            path: SECRET_PATH,
            service: "home",
          })
        ),
        shown: rows.services.map(({ also_sent_by: also, id }) => [id, also]),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    beside: ["gateway"],
    plain: { ...OWNER_AND_CONNECT, other: "ok" },
    secret: ONLY_OWNER,
    shown: [["home", ["gateway"]]],
  });
});

test("the list opens nothing for a service only its owner reads", async () => {
  const { run } = await world(home, { home: ["gateway"] });
  const exit = await run(byCaller(plain));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ONLY_OWNER);
});

test("connect::request-exact asks who calls before it looks for the account", async () => {
  const { run } = await world(shared);
  const exit = await run(byCaller(exact));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    ...ONLY_OWNER,
    outside: "ExactAccountRefused",
    owner: "ExactAccountRefused",
  });
});

test("a request whose caller the engine cannot name now fails as one to try again", async () => {
  const { run } = await world(shared);
  const before = provider.apiCalls.length;
  const exit = await run(
    outcome(plain()).pipe(
      Effect.provideService(CallingWorker, {
        now: Effect.succeed({ _tag: "unknown" } as const),
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, "ServiceUnavailable");
  assert.equal(provider.apiCalls.length, before);
});

test("a service whose pin was taken away is sent for by the worker named like it, before it registers again", async () => {
  const { run } = await world(shared);
  const exit = await run(
    Effect.gen(function* unpinned() {
      // The pinned worker's registration keeps no owner of its own.
      yield* claim("home").pipe(
        as(callers.owner),
        Effect.provideService(PinnedOwners, { home: "home" })
      );
      const owner = yield* ownerOf("home");
      return { owner, plain: yield* byCaller(plain) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.owner, Option.none());
  assert.deepEqual(exit.value.plain, OWNER_AND_CONNECT);
});

test("a door for a service's own worker fails as a call when the engine does not say who calls", async () => {
  const { run } = await world(home);
  const exit = await run(
    check().pipe(
      as(callers.owner),
      Effect.provideService(CallingWorker, {
        now: Effect.succeed({ _tag: "unknown" } as const),
      })
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /did not say which worker is calling/u);
  assert.doesNotMatch(String(exit), /NotOwner/u);
});

/** The same request by a caller as the engine has it; the connection id in its payload counts for nothing. */
const through = (
  worker: string | undefined,
  recognised: Recognition,
  unnamed?: Caller
) =>
  outcome(plain()).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::request",
      invocationId: "test",
      payload: { _caller_worker_id: "home's own" },
      recognised: Effect.succeed(recognised),
      unnamed: unnamed === undefined ? undefined : Effect.succeed(unnamed),
      within: undefined,
    })
  );

test("auth::get_token says to ask again when the engine does not say who asks, whatever the provider is called", async () => {
  const { run } = await world(shared);
  const exit = await run(
    Effect.all(
      ["home", "home::main", "email::main"].map((asked) =>
        outcome(authGetTokenLive.handler({ provider: asked }))
      )
    ).pipe(
      Effect.provideService(CallingWorker, {
        now: Effect.succeed({ _tag: "unknown" } as const),
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value,
    exit.value.map(() => "ServiceUnavailable")
  );
});

test("the request goes by who the engine says calls, whatever its payload says", async () => {
  const { run } = await world(shared);
  const exit = await run(
    Effect.all([
      through("home", "recognised"),
      through("home", "elsewhere"),
      through("gateway", "recognised"),
      through("browser:tab", "recognised"),
      through(undefined, "unidentified"),
      through(undefined, "unidentified", {
        name: "home",
        recognition: "recognised",
      }),
      through(undefined, "unidentified", {
        name: undefined,
        recognition: "unanswered",
      }),
    ]).pipe(Effect.provide(callingWorkerLayer))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [
    "ok",
    "NotOwner",
    "NotOwner",
    "NotOwner",
    "NotOwner",
    "ok",
    "ServiceUnavailable",
  ]);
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
