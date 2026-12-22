// A request for one account by its own id and one host (`ExactAccount`): sent as that account to
// that host, or refused with the same empty failure and nothing sent. The refusals hold through a
// rename, a name taken over, a renewed sign-in and a redirect, and leave no name or address behind.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Redacted, Result, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
} from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { beforeEach, test } from "vitest";

import {
  AccountRecord,
  findAccount,
  saveAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import {
  ExactAccount,
  ExactAccountRefused,
  getAccountById,
  request,
  requestExact,
} from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { getAccountByIdLive, requestExactLive } from "../src/exact-account.ts";
import { renameAccountLive, requestLive } from "../src/functions.ts";
import { decodeGrant, encodeGrant } from "../src/grant.ts";
import type { Grant } from "../src/grant.ts";
import { defineService } from "../src/kit.ts";
import { withConnect } from "../src/testing.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, inScope, makeWorld } from "./harness.ts";
import type { World } from "./harness.ts";
import { PLEX, recordingTracer } from "./listed-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const SERVICE = provider.service.id;
const HOST = new URL(provider.service.api.base_url).host;

beforeEach(() => {
  provider.apiCalls.length = 0;
  provider.onRefresh = undefined;
});

/** Runs once, as the service gets its next API request and before it answers. */
const whenAsked = (run: () => void) => {
  const calls = provider.apiCalls;
  const { push } = calls;
  calls.push = (...each) => {
    calls.push = push;
    run();
    return push.apply(calls, each);
  };
};

const world = (state = memoryState()) => {
  const events: WideEvent[] = [];
  const { traced, tracer } = recordingTracer();
  const made = makeWorld(
    {
      onEvent: (event) => {
        events.push(event);
      },
    },
    undefined,
    state
  );
  const live = serve(requestLive, requestExactLive, getAccountByIdLive).pipe(
    Layer.provideMerge(made.layer)
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) =>
    await Effect.runPromiseExit(
      effect.pipe(Effect.provide(live), Effect.withTracer(tracer))
    );
  return { events, made, run, traced };
};

const idOf = (account: string) =>
  storedAccount({ account, service: SERVICE }).pipe(
    Effect.map((found) => {
      const id = Option.getOrUndefined(found)?.account_id;
      assert.ok(id !== undefined, `${account} has no id`);
      return id;
    })
  );

const exactly = (account_id: string, host = HOST) =>
  ({ account_id, follow_redirects: false, host }) as const;

const asked = (path: string) => ({
  path,
  ...(path.includes("{") && { params: { item: "secret-item" } }),
  service: SERVICE,
});

const get = (account: ExactAccount, path = "/api/items/{item}") =>
  call(requestExact, { ...asked(path), account });

const getNamed = (account: string, path = "/api/items/{item}") =>
  call(request, { ...asked(path), account, method: "GET" });

/** The failure's tag and fields, and what reached the service because of the request. */
const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* refused() {
    const before = provider.apiCalls.length;
    const error = yield* Effect.flip(effect);
    return { error, sent: provider.apiCalls.slice(before) };
  });

const assertRefused = (
  {
    error,
    sent,
  }: { readonly error: unknown; readonly sent: readonly string[] },
  why: string
) => {
  assert.ok(error instanceof ExactAccountRefused, `${why}: ${String(error)}`);
  assert.deepEqual(Object.keys(error).toSorted(), ["_tag"], why);
  assert.deepEqual(sent, [], why);
};

/** Two accounts, main the default. */
const two = Effect.gen(function* twoAccounts() {
  const { person } = provider;
  yield* connect(provider, "main");
  provider.person = { email: "other@example.com", id: "2002" };
  yield* connect(provider, "other");
  provider.person = person;
  return { main: yield* idOf("main"), other: yield* idOf("other") };
});

/** Rewrites the stored sign-in of an account as `change` answers it. */
const rewriteGrant = (
  made: World,
  account: string,
  change: (grant: Grant) => Grant
) => {
  const name = tokenName(SERVICE, account);
  const grant = Option.getOrThrow(decodeGrant(made.secrets.get(name)));
  made.secrets.set(name, encodeGrant(change(grant)));
};

test("the account is found by its id, whatever it is called now", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* renamed() {
      const ids = yield* two;
      const first = yield* get(exactly(ids.other));
      yield* renameAccountLive.handler({
        account: "other",
        service: SERVICE,
        to: "moved",
      });
      const second = yield* get(exactly(ids.other));
      const read = yield* call(getAccountById, {
        account_id: ids.other,
        service: SERVICE,
      });
      return { first, ids, read, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, ids, read, second } = exit.value;
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first).toSorted(), [
    "body",
    "content_type",
    "headers",
    "status",
  ]);
  assert.equal(second.status, 200);
  assert.equal(read.account, "moved");
  assert.equal(read.account_id, ids.other);
});

test("another host, an unknown id and an account of no id are refused before anything is sent", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* refusedFirst() {
      const ids = yield* two;
      const host = yield* refusal(get(exactly(ids.main, "gitlab.example.com")));
      const port = yield* refusal(
        get(exactly(ids.main, HOST.replace(/:\d+$/u, "")))
      );
      const nobody = "00000000-0000-4000-8000-000000000000";
      const unknown = yield* refusal(get(exactly(nobody)));
      const read = yield* refusal(
        call(getAccountById, { account_id: nobody, service: SERVICE })
      );
      const kept = Option.getOrThrow(
        yield* storedAccount({ account: "main", service: SERVICE })
      );
      const { account_id: id, ...older } = kept;
      yield* call(stateSet, {
        key: `${SERVICE}:main`,
        scope: "connect.accounts",
        value: Schema.encodeSync(AccountRecord)(older),
      });
      const without = yield* refusal(get(exactly(id ?? "")));
      return { host, port, read, unknown, without };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const [why, refused] of Object.entries(exit.value)) {
    assertRefused(refused, why);
  }
});

test("an account that took the name over is not the one asked for", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* takenOver() {
      const ids = yield* two;
      const main = yield* findAccount(SERVICE, "main");
      // The name now holds another account, with the sign-in of the one before still stored.
      yield* saveAccount({
        ...main,
        account_id: "11111111-1111-4111-8111-111111111111",
      });
      const before = yield* refusal(get(exactly(ids.main)));
      const now = yield* refusal(
        get(exactly("11111111-1111-4111-8111-111111111111"))
      );
      return { before, now };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assertRefused(exit.value.before, "the account that was there");
  assertRefused(exit.value.now, "the new one, whose sign-in is another's");
});

test("a stored sign-in that does not say whose it is serves a name, never an exact account", async () => {
  const { made, run } = world();
  const setUp = await run(two);
  assert.ok(Exit.isSuccess(setUp), String(setUp));
  rewriteGrant(made, "main", ({ account_id: _whose, ...grant }) => grant);
  // A new connect, which remembers no sign-in.
  const exit = await run(
    Effect.gen(function* unowned() {
      const exact = yield* refusal(get(exactly(setUp.value.main)));
      const named = yield* getNamed("main");
      const again = yield* refusal(get(exactly(setUp.value.main)));
      const stored = yield* findAccount(SERVICE, "main");
      return { again, exact, named, stored };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, exact, named, stored } = exit.value;
  assertRefused(exact, "read from the store");
  assertRefused(again, "remembered from the named call");
  assert.equal(named.status, 200);
  // The refusal is this caller's alone: the account still works for the others.
  assert.equal(stored.status, "connected");
});

test("a refused token is renewed once for the same account, and never after its name went to another", async () => {
  const state = memoryState();
  const { run } = world(state);
  const exit = await run(
    Effect.gen(function* renewed() {
      const ids = yield* two;
      provider.expireAccessToken();
      const { refreshes } = provider;
      const same = yield* get(exactly(ids.other));
      const renewals = provider.refreshes - refreshes;
      const other = yield* findAccount(SERVICE, "other");
      provider.expireAccessToken();
      const calls = provider.apiCalls.length;
      // As the service turns the token down, the name goes to another account.
      whenAsked(() => {
        state(stateSet.id, {
          key: `${SERVICE}:other`,
          scope: "connect.accounts",
          value: Schema.encodeSync(AccountRecord)({
            ...other,
            account_id: "22222222-2222-4222-8222-222222222222",
          }),
        });
      });
      const error = yield* Effect.flip(get(exactly(ids.other)));
      return {
        error,
        refreshed: provider.refreshes - refreshes,
        renewals,
        same,
        sent: provider.apiCalls.slice(calls),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { error, refreshed, renewals, same, sent } = exit.value;
  assert.equal(same.status, 200);
  assert.equal(renewals, 1);
  assert.ok(error instanceof ExactAccountRefused, String(error));
  // Neither the retry nor a renewal was made for the account that has the name now.
  assert.equal(refreshed, renewals);
  assert.equal(
    sent.filter((each) => each.includes("/api/items/")).length,
    1,
    sent.join(",")
  );
});

test("a redirect within the service is refused, not followed, and says nothing of where it led", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* redirected() {
      const ids = yield* two;
      const named = yield* getNamed("main", "/api/hop");
      const calls = provider.apiCalls.length;
      const error = yield* Effect.flip(get(exactly(ids.main), "/api/hop"));
      return { error, named, sent: provider.apiCalls.slice(calls) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.named.status, 200);
  assert.ok(exit.value.error instanceof ExactAccountRefused);
  assert.deepEqual(exit.value.sent, ["GET /api/hop"]);
});

test("nothing on a wide event or a span names the account, the host or a value", async () => {
  const { events, run, traced } = world();
  const exit = await run(
    Effect.gen(function* quiet() {
      const ids = yield* two;
      events.length = 0;
      traced.length = 0;
      yield* get(exactly(ids.main));
      yield* get(exactly(ids.main), "/api/plain-secret");
      yield* refusal(get(exactly(ids.main, "gitlab.example.com")));
      yield* call(getAccountById, {
        account_id: ids.main,
        service: SERVICE,
      });
      return ids;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(events.length, 4);
  const text = `${JSON.stringify(events)}\n${traced.join("\n")}`;
  for (const value of [
    exit.value.main,
    '"main"',
    "=main",
    HOST,
    "server.address",
    "gitlab.example.com",
    "secret-item",
    "plain-secret",
  ]) {
    assert.ok(!text.includes(value), `${value} was recorded`);
  }
  assert.ok(text.includes("/api/items/{item}"), "the template is recorded");
});

test("the kit sends an exact account, and answers a refusal without saying which", async () => {
  const { events, run } = world();
  const kit = defineService(provider.service);
  const exit = await run(
    Effect.gen(function* throughTheKit() {
      const ids = yield* two;
      events.length = 0;
      const sent = yield* kit.send({
        account: exactly(ids.main),
        method: "GET",
        path: "/api/me",
      });
      const refused = yield* Effect.flip(
        kit.send({
          account: exactly(ids.main, "gitlab.example.com"),
          method: "GET",
          path: "/api/me",
        })
      );
      return { ids, refused, sent };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { refused, sent } = exit.value;
  assert.ok(sent !== null);
  assert.equal(refused._tag, "ServiceUnavailable");
  assert.ok(!JSON.stringify(refused).includes("main"));
  assert.ok(!JSON.stringify(refused).includes("example"));
});

test("a worker's own function that sends through the kit records neither the account nor its labels", async () => {
  const { events, run } = world();
  const kit = defineService(provider.service);
  const read = defineFunction({
    description: "Reads as one exact account.",
    id: "test::read",
    input: Schema.Struct({
      account: Schema.Union([Schema.String, ExactAccount]),
    }),
    output: Schema.Unknown,
    readOnly: true,
  });
  const readLive = implement(read, ({ account }) =>
    kit.send({ account, method: "GET", path: "/api/me" }).pipe(Effect.orDie)
  );
  const ask = (account: string | ExactAccount) =>
    call(read, { account }).pipe(Effect.provide(serve(readLive)));
  const exit = await run(
    Effect.gen(function* served() {
      const ids = yield* two;
      const own = () =>
        JSON.stringify(events.filter((event) => SERVICE in event));
      events.length = 0;
      yield* ask("main");
      const named = own();
      events.length = 0;
      yield* ask(exactly(ids.main));
      return { exact: own(), named };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { exact, named } = exit.value;
  assert.ok(named.includes('"account":"main"'), named);
  assert.ok(exact.includes('"exact":true'), exact);
  assert.ok(!exact.includes("main") && !exact.includes("labels"), exact);
});

test("the kit takes an exact account for a plain GET alone, and sends nothing else", async () => {
  const { run } = world();
  const kit = defineService(provider.service);
  const exit = await run(
    Effect.gen(function* others() {
      const ids = yield* two;
      const account = exactly(ids.main);
      const before = provider.apiCalls.length;
      const outcomes = yield* Effect.all(
        [
          { method: "POST" as const },
          { body: { a: 1 }, method: "GET" as const },
          { method: "GET" as const, target: "a-server" },
          { method: "GET" as const, site: "api.example.com" },
          {
            media: { origin: "https://media.example.com" },
            method: "GET" as const,
          },
        ].map((input) =>
          Effect.exit(kit.send({ account, path: "/api/me", ...input }))
        )
      );
      return { outcomes, sent: provider.apiCalls.length - before };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const outcome of exit.value.outcomes) {
    assert.ok(Exit.hasDies(outcome), String(outcome));
  }
  assert.equal(exit.value.sent, 0);
});

test("a connect from before exact accounts answers nothing, and nothing is sent", async () => {
  const made = makeWorld();
  const kit = defineService(provider.service);
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* older() {
      const ids = yield* two;
      return yield* refusal(
        kit.send({
          account: exactly(ids.main),
          method: "GET",
          path: "/api/me",
        })
      );
    }).pipe(
      Effect.provide(serve(requestLive).pipe(Layer.provideMerge(made.layer)))
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.error._tag, "ServiceUnavailable");
  assert.deepEqual(exit.value.sent, []);
});

test("a service whose requests connect cannot hold to one address is refused before any account is read", async () => {
  const { events, run } = world();
  const exit = await run(
    Effect.gen(function* unheld() {
      const ids = yield* two;
      const as = (service: Service) =>
        Effect.gen(function* registeredAs() {
          yield* services.set(SERVICE, service);
          return yield* refusal(get(exactly(ids.main)));
        });
      const { api } = provider.service;
      events.length = 0;
      const listed = yield* as({
        ...provider.service,
        api: { ...api, discovered: PLEX },
      });
      const judged = JSON.stringify(events);
      const web = yield* as({
        ...provider.service,
        auth: { site: "tasks", type: "web_session" },
      });
      return { judged, listed, web };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { judged, listed, web } = exit.value;
  assertRefused(listed, "a service that lists its own addresses");
  assert.ok(judged.includes("not_exact"), judged);
  assert.equal(web.error._tag, "RequestRefused");
  assert.deepEqual(web.sent, []);
});

test("a refused token is never tried at an identity address on another host", async () => {
  const { run } = world();
  // localhost is another host than 127.0.0.1, and reaches the same service.
  const url = `http://localhost:${new URL(provider.service.api.base_url).port}/api/me`;
  const elsewhere = {
    ...provider.service,
    identity: { id: "id", name: "email", url },
  };
  const exit = await run(
    Effect.gen(function* confirmed() {
      yield* connect(provider, "main", elsewhere);
      const id = yield* idOf("main");
      const calls = () =>
        provider.apiCalls.filter((each) => each === "GET /api/me").length;
      provider.expireAccessToken();
      const before = calls();
      const answer = yield* get(exactly(id));
      const exact = calls() - before;
      const named = yield* getNamed("main");
      return { answer, exact, named, others: calls() - before - exact };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, exact, named, others } = exit.value;
  // The refusal is the caller's own answer; a call by name asks there and renews.
  assert.equal(answer.status, 401);
  assert.equal(exact, 0);
  assert.equal(named.status, 200);
  assert.ok(others >= 1, `asked ${others} times`);
});

test("connect's stand-in holds a worker to the one account and host it stands in for", async () => {
  const { account_id } = exactly("33333333-3333-4333-8333-333333333333");
  const service = defineService(provider.service);
  const read = defineFunction({
    description: "Reads as one exact account.",
    id: "test::read",
    input: Schema.Struct({ account: ExactAccount }),
    output: Schema.Unknown,
    readOnly: true,
  });
  const live = serve(
    implement(read, ({ account }) =>
      service
        .send({ account, method: "GET", path: "/api/me" })
        .pipe(Effect.orDie)
    )
  );
  const { run, sent } = withConnect(
    live,
    { body: { ok: true }, status: 200 },
    { account: { account: "named", account_id }, service: provider.service }
  );
  const first = await run(call(read, { account: exactly(account_id) }));
  assert.ok(Result.isSuccess(first));
  assert.deepEqual(first.success, { ok: true });
  assert.deepEqual(
    sent.map(({ account, exact }) => ({ account, exact })),
    [{ account: undefined, exact: exactly(account_id) }]
  );
  for (const other of [
    exactly(account_id, "gitlab.example.com"),
    exactly("44444444-4444-4444-8444-444444444444"),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is counted on its own
    assert.ok(Result.isFailure(await run(call(read, { account: other }))));
  }
  assert.equal(sent.length, 1);
});

test("the account is judged again as its credential is read", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* stale() {
      const credentials = yield* Credentials;
      yield* two;
      const record = yield* findAccount(SERVICE, "main");
      // Remembered from here on, so the stored sign-in is not what is judged below.
      yield* credentials.token(provider.service, record, undefined, true);
      yield* saveAccount({ ...record, site: "elsewhere.example.com" });
      const named = yield* credentials.token(provider.service, record);
      const moved = yield* Effect.flip(
        credentials.token(provider.service, record, undefined, true)
      );
      return { moved, named };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.moved._tag, "SignInRequired");
});

test("another account's sign-in is never handed out, even when it takes the name as the token is renewed", async () => {
  const state = memoryState();
  let reads = -1;
  // Set once both accounts are there.
  let takeOver: (() => void) | undefined;
  const made = makeWorld(
    {},
    (sent, proceed) => {
      if (
        reads < 0 ||
        sent.functionId !== stateGet.id ||
        !inScope("connect.accounts")(sent.payload)
      ) {
        return proceed;
      }
      reads += 1;
      // The first read finds the account asked for; from the next one on, the name is another's.
      return reads === 2
        ? Effect.suspend(() => {
            takeOver?.();
            return proceed;
          })
        : proceed;
    },
    state
  );
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* race() {
      const credentials = yield* Credentials;
      yield* two;
      const main = yield* findAccount(SERVICE, "main");
      const other = yield* findAccount(SERVICE, "other");
      const mine = yield* credentials.token(provider.service, main);
      const theirs = yield* credentials.token(provider.service, other);
      takeOver = () => {
        state(stateSet.id, {
          key: `${SERVICE}:main`,
          scope: "connect.accounts",
          value: Schema.encodeSync(AccountRecord)({
            ...other,
            account: "main",
          }),
        });
        const taken = made.secrets.get(tokenName(SERVICE, "other"));
        assert.ok(taken !== undefined);
        made.secrets.set(tokenName(SERVICE, "main"), taken);
      };
      reads = 0;
      const answer = yield* Effect.exit(
        credentials.token(provider.service, main, mine, true)
      );
      return { answer, theirs };
    }).pipe(Effect.provide(made.layer))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, theirs } = exit.value;
  assert.ok(reads >= 2, `the name was read ${reads} times`);
  assert.ok(
    Exit.isFailure(answer),
    `it handed out ${Exit.isSuccess(answer) && Redacted.value(answer.value) === Redacted.value(theirs) ? "the other account's token" : "a token"}`
  );
});

test("only the whole object is an exact account", () => {
  const good = exactly(
    "11111111-1111-4111-8111-111111111111",
    "git.example.com"
  );
  const is = Schema.is(ExactAccount);
  assert.ok(is(good));
  assert.ok(is({ ...good, host: "git.example.com:8443" }));
  for (const host of [
    "",
    "Git.example.com",
    "https://git.example.com",
    "git.example.com/",
    "git.example.com.",
    "@git.example.com",
    "git..example.com",
    "git.example.com:",
    "git.example.com:443",
    "git.example.com:0",
    "git.example.com:08443",
  ]) {
    assert.ok(!is({ ...good, host }), host);
  }
  assert.ok(!is({ ...good, account_id: "main" }));
  assert.ok(
    !is({
      ...good,
      account_id: good.account_id.toUpperCase().replace("1", "A"),
    })
  );
  assert.ok(!is({ ...good, follow_redirects: true }));
  assert.ok(!is({ account_id: good.account_id, host: good.host }));
});
