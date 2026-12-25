// A service only its own worker reads (auth.read_by: owner) on the doors left that could send its
// key for someone else: linking a key already in the store (connect::accounts::link, POST
// /connect/link, and the page's saved key) sends it for its owner alone, while a key the person
// pastes is sent as typed; a check that is due waits at least an hour whatever check_every_hours
// says; a declared copy is never kept of it; a service joining its suite does not get its key; a
// delivery whose check cannot be made confirms nothing; and a description stored before the pin
// rule, first taken by another worker, has no owner for any door.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import type { Invocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { configurationGet, configurationList } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import { confirmDelivery, deliveryStates } from "../src/deliver.ts";
import { checkAccountsLive, requestLive } from "../src/functions.ts";
import { savedKeyName } from "../src/key-bindings.ts";
import { link, linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { linkPageLive } from "../src/routes.ts";
import { claim } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { makeWorld, open, POSTED } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;
const KEY = "hk-the-owners-key-0123456789";
const PASTED = "hk-a-pasted-key-0123456789";
provider.keys.set(KEY, { email: "home@example.com", id: "u-home" });
provider.keys.set(PASTED, { email: "other@example.com", id: "u-other" });

const home: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", read_by: "owner", type: "api_key" },
  id: "home",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Home",
};

/** The same service without read_by: any caller, as before. */
const shared: Service = {
  ...home,
  auth: { in: "header", name: "x-api-key", type: "api_key" },
};

const worker = (name: string | undefined): Invocation["caller"] => ({
  function: undefined,
  invocation: undefined,
  worker: name,
});
const as =
  (caller: Invocation["caller"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller,
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** The page's own caller: a browser client of the console. */
const PAGE = worker("browser:console");

/** The tag a call failed with, or "ok". */
const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.match(effect, {
    onFailure: (failed) => failed._tag,
    onSuccess: () => "ok",
  });

/** A world with `service` described, owned by `owner`, and its key linked as main by its owner. */
const world = async (
  service: Service,
  options: WorldOptions = {},
  owner = "home"
) => {
  const made = makeWorld({
    deliver_to: { home: ["slack"] },
    owner_reads: ["home"],
    ...options,
  });
  made.secrets.set("HOME_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  const ready = await opened.run(
    Effect.gen(function* describe() {
      yield* services.set(service.id, service);
      yield* claim(service.id).pipe(as(worker(owner)));
      yield* link({
        secret: "secret://HOME_MAIN_KEY",
        service: service.id,
      }).pipe(as(worker(owner)));
    })
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  return { made, run: opened.run };
};

/** How many requests reached the service while `effect` ran, and what it came to. */
const counted = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* counting() {
    const before = provider.apiCalls.length;
    const exit = yield* Effect.exit(effect);
    return { exit, sent: provider.apiCalls.length - before };
  });

/** What a run came to, which must have succeeded. */
const value = <A, E>(exit: Exit.Exit<A, E>): A => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const checkedAgo = (
  made: Awaited<ReturnType<typeof world>>["made"],
  ms: number
) => {
  made.changeAccount("home", "main", (stored) => ({
    ...stored,
    checked_at: new Date(Date.now() - ms).toISOString(),
  }));
};

test("a key only its owner reads is checked no more often than hourly, whatever check_every_hours says", async () => {
  const { made, run } = await world(home, { check_every_hours: 0.0001 });
  const seen = value(
    await run(
      Effect.gen(function* recently() {
        const sent: Record<string, number> = {};
        for (const [name, caller] of [
          ["another worker", worker("gateway")],
          ["the cron", undefined],
        ] as const) {
          checkedAgo(made, 1000);
          const swept = yield* counted(
            checkAccountsLive.handler({}).pipe(as(caller))
          );
          assert.ok(Exit.isSuccess(swept.exit), String(swept.exit));
          sent[name] = swept.sent;
        }
        return sent;
      })
    )
  );
  assert.deepEqual(seen, { "another worker": 0, "the cron": 0 });
  // Once the hour has passed it is due again, on connect's schedule.
  checkedAgo(made, 3_700_000);
  const due = value(
    await run(counted(checkAccountsLive.handler({}).pipe(as(undefined))))
  );
  assert.equal(due.sent, 1);
});

test("a service without read_by is still checked as often as check_every_hours says", async () => {
  const { made, run } = await world(shared, { check_every_hours: 0.0001 });
  checkedAgo(made, 1000);
  const { sent } = value(
    await run(
      counted(checkAccountsLive.handler({}).pipe(as(worker("gateway"))))
    )
  );
  assert.equal(sent, 1);
});

test("connect::accounts::link of a key already kept is refused for a service only its owner reads, and sends nothing", async () => {
  const { run } = await world(home);
  const { exit, sent } = value(
    await run(
      counted(
        outcome(
          linkKeyLive
            .handler({
              account: "main",
              secret: "secret://HOME_MAIN_KEY",
              service: "home",
            })
            .pipe(as(PAGE))
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value, "SignInFailed");
  assert.equal(sent, 0);
  // The person's words name the service and say what to do.
  const failed = await run(
    linkKeyLive
      .handler({
        account: "main",
        secret: "secret://HOME_MAIN_KEY",
        service: "home",
      })
      .pipe(as(PAGE), Effect.flip)
  );
  assert.ok(Exit.isSuccess(failed));
  assert.match(
    failed.value.message,
    /Home's key is used only by the part of this server it belongs to.*Paste the key/u
  );
});

test("connect::accounts::link of a kept key still connects a service without read_by", async () => {
  const { run } = await world(shared);
  const { exit, sent } = value(
    await run(
      counted(
        outcome(
          linkKeyLive
            .handler({
              account: "main",
              secret: "secret://HOME_MAIN_KEY",
              service: "home",
            })
            .pipe(as(PAGE))
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value, "ok");
  assert.equal(sent, 1);
});

test("POST /connect/link of a kept key is refused for a service only its owner reads, and sends nothing", async () => {
  const { run } = await world(home);
  const { exit, sent } = value(
    await run(
      counted(
        linkPageLive
          .handler({
            ...POSTED,
            query_params: {
              account: "main",
              secret: "secret://HOME_MAIN_KEY",
              service: "home",
            },
          })
          .pipe(as(worker("http")))
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 400);
  assert.equal(sent, 0);
});

test("the page's pasted key is sent as typed, while a key saved on the page is not connected for a service only its owner reads", async () => {
  const { made, run } = await world(home);
  const pasted = value(
    await run(
      counted(
        outcome(
          linkNewKeyLive
            .handler({ key: PASTED, service: "home" })
            .pipe(as(PAGE))
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(pasted.exit));
  assert.equal(pasted.exit.value, "ok");
  assert.equal(pasted.sent, 1);
  // A key saved on the page before, under the service's saved name: not offered, and not sent.
  made.secrets.set(savedKeyName("home"), KEY);
  const saved = value(
    await run(
      counted(
        outcome(linkNewKeyLive.handler({ service: "home" }).pipe(as(PAGE)))
      )
    )
  );
  assert.ok(Exit.isSuccess(saved.exit));
  assert.equal(saved.exit.value, "SignInFailed");
  assert.equal(saved.sent, 0);
});

test("a key saved on the page for a service only its owner reads is said to be pasted again, not offered", async () => {
  const made = makeWorld({ owner_reads: ["home"] });
  made.secrets.set(savedKeyName("home"), KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* listed() {
      yield* services.set(home.id, home);
      yield* claim(home.id).pipe(as(worker("home")));
      return (yield* listServicesLive.handler({}).pipe(as(PAGE))).services.find(
        (each) => each.id === "home"
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.saved_key, undefined);
  assert.equal(exit.value?.saved_key_unusable, true);
});

test("another worker's service joining the suite of a key only its owner reads gets no request sent with it", async () => {
  const { run } = await world(home);
  const { exit, sent } = value(
    await run(
      counted(
        Effect.gen(function* join() {
          const registered = yield* outcome(
            registerServiceLive
              .handler({
                ...shared,
                id: "home-x",
                name: "Home X",
                suite: { id: "home", name: "Home" },
              })
              .pipe(as(worker("gateway")))
          );
          const requested = yield* outcome(
            requestLive
              .handler({ method: "GET", path: "/api/me", service: "home-x" })
              .pipe(as(worker("gateway")))
          );
          return { registered, requested };
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.notEqual(exit.value.requested, "ok");
  assert.equal(sent, 0);
});

test("a forced check-all from a name that only looks like the owner's sends nothing", async () => {
  const { made, run } = await world(home);
  const seen = value(
    await run(
      Effect.gen(function* lookAlikes() {
        const sent: Record<string, number> = {};
        for (const name of [
          "\uFF48ome",
          "home\u00A0",
          "home\u200B",
          "HOME",
          "hom",
          "home ",
        ]) {
          checkedAgo(made, 0);
          const swept = yield* counted(
            checkAccountsLive.handler({ force: true }).pipe(as(worker(name)))
          );
          assert.ok(Exit.isSuccess(swept.exit), String(swept.exit));
          sent[JSON.stringify(name)] = swept.sent;
        }
        return sent;
      })
    )
  );
  assert.ok(
    Object.values(seen).every((sent) => sent === 0),
    JSON.stringify(seen)
  );
});

/** The declarations, the stand-in on this machine allowed. */
const declaring = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

test("a declaration cannot copy or deliver a key only its owner reads to another worker", async () => {
  const made = makeWorld({ owner_reads: ["home"] });
  const opened = open(made);
  onTestFinished(opened.close);
  // Its copy's readers and its delivery's worker may only be the declared owner, the key's owner.
  const declarations = declaring(
    {
      description: home,
      owner: "home",
      store_as: { readers: ["gateway"], secret: "HOME_COPY" },
    },
    {
      description: {
        ...home,
        deliver: { secret: "HOME_TWO_COPY", worker: "gateway" },
        id: "home-two",
      },
      owner: "home-two",
    }
  );
  const exit = await opened.run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      const pasted = yield* outcome(
        linkNewKeyLive.handler({ key: PASTED, service: "home" }).pipe(as(PAGE))
      );
      yield* syncDeclared();
      return pasted;
    }).pipe(Effect.provideService(Declared, declarations))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    declarations.entries.map((entry) => entry.reason),
    ["readers_not_owner", "deliver_not_owner"]
  );
  assert.equal(exit.value, "UnknownService");
  assert.equal(made.secrets.has("HOME_COPY"), false);
  assert.equal(made.secrets.has("HOME_TWO_COPY"), false);
});

/** The engine's settings, with one entry that cannot be read now. */
const settingsDown = serve(
  implement(configurationList, () =>
    Effect.succeed({ configurations: [{ id: "somewhere" }] })
  ),
  implement(configurationGet, ({ id }) =>
    Effect.die(new Error(`${id} could not be read`))
  )
);

/** The engine's settings, with no entry reading anything: nothing stands in a delivery's way. */
const noSettings = serve(
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

test("a delivery allowed before its service was read by its owner alone is not confirmed while settings cannot be read", async () => {
  const { run } = await world({
    ...shared,
    deliver: { secret: "HOME_TOKEN", worker: "slack" },
  });
  const ask = authGetTokenLive
    .handler({ provider: "home" })
    .pipe(as(worker("slack")));
  const exit = await run(
    Effect.gen(function* allowedThenOwnerOnly() {
      const before = Option.getOrThrow(yield* services.get("home"));
      yield* confirmDelivery(
        before,
        {
          account: "main",
          secret: "HOME_TOKEN",
          suite: "home",
          worker: "slack",
        },
        []
      ).pipe(Effect.provide(noSettings));
      // Settings that cannot be read keep an ordinary delivery running meanwhile.
      const ordinary = (yield* deliveryStates(before)).map(
        (state) => state.confirmed
      );
      const ordinaryToken = yield* ask;
      yield* services.set("home", {
        ...home,
        deliver: { secret: "HOME_TOKEN", worker: "slack" },
      });
      const after = Option.getOrThrow(yield* services.get("home"));
      const owned = (yield* deliveryStates(after)).map(
        (state) => state.confirmed
      );
      return { ordinary, ordinaryToken, owned, ownedToken: yield* ask };
    }).pipe(Effect.provide(settingsDown))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.ordinary, [true]);
  assert.equal(exit.value.ordinaryToken?.type, "api_key");
  assert.deepEqual(exit.value.owned, [false]);
  assert.equal(exit.value.ownedToken, null);
});

test("a description stored before the pin rule, first taken by another worker, has no owner on any door", async () => {
  const made = makeWorld({ owner_reads: ["home"] });
  made.secrets.set("HOME_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* taken() {
      yield* claim(home.id).pipe(as(worker("gateway")));
      yield* services.set(home.id, shared);
      yield* link({ secret: "secret://HOME_MAIN_KEY", service: home.id });
      // The description became read by its owner alone after another worker had taken it.
      yield* services.set(home.id, home);
      const seen: Record<string, string> = {};
      for (const name of ["gateway", "home"]) {
        seen[`request ${name}`] = yield* outcome(
          requestLive
            .handler({ method: "GET", path: "/api/me", service: "home" })
            .pipe(as(worker(name)))
        );
        const token = yield* authGetTokenLive
          .handler({ provider: "home" })
          .pipe(as(worker(name)));
        seen[`get_token ${name}`] = token === null ? "null" : token.type;
      }
      return seen;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    "get_token gateway": "null",
    "get_token home": "null",
    "request gateway": "NotOwner",
    "request home": "NotOwner",
  });
});
