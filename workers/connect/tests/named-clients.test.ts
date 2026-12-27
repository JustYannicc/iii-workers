// Several named OAuth clients for one suite: each account signs in with one, keeps it, and renews
// with it alone, whatever the default is now; a client goes, or changes its id, only while no
// account is bound to it; and the single client kept before names is read as "Default".
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema } from "effect";
import { call, CallFailed, CurrentInvocation, serve } from "iii-effect";
import { stateSet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { findAccount, services, signsInAt } from "../src/accounts.ts";
import {
  addClient,
  clientsChanged,
  listClients,
  updateClient,
} from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import {
  addClientLive,
  keepClientSecretLive,
  removeClientLive,
  setClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import {
  clientsOf,
  LEGACY_REF,
  operatorClients,
} from "../src/oauth-clients.ts";
import { fromSaying } from "../src/said.ts";
import { registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { expectEnded, posted } from "./attempt-checks.ts";
import { connect, inScope, makeWorld, open } from "./harness.ts";
import type { Intercept, WorldOptions } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const ADA = { email: "ada@example.com", id: "u-1" };
const BEA = { email: "bea@example.com", id: "u-2" };

// A service that signs in only with an OAuth client whoever runs the engine gives connect.
const desk: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "desk",
  name: "Desk",
};
const AT = signsInAt(desk.auth);

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail", String(exit));
  return reason.error;
};

const worldOf = (options: WorldOptions = {}, intercept?: Intercept) => {
  const world = makeWorld(options, intercept);
  const opened = open(world);
  onTestFinished(opened.close);
  return { run: opened.run, world };
};

const get = (account: string) =>
  requestLive.handler({
    account,
    method: "GET",
    path: "/api/items",
    service: "desk",
  });

/** The client ids and secrets the token endpoint was asked with from `from` on. */
const askedSince = (from: number) =>
  provider.clientIds
    .slice(from)
    .map((id, at) => `${id}:${provider.clientSecrets[from + at] ?? ""}`);

/** Expire the access token issued to this account, even if another signed in since. */
const renewed = (account: string, token = provider.accessToken) =>
  Effect.gen(function* renewedNow() {
    assert.ok(token !== undefined);
    provider.expire(token);
    const from = provider.clientIds.length;
    const answer = yield* get(account);
    return { answer, asked: askedSince(from) };
  });

const add = (
  name: string,
  clientId: string,
  secret: string,
  makeDefault = false
) =>
  addClientLive.handler({
    client_id: clientId,
    name,
    secret: { pasted: secret },
    suite: "desk",
    make_default: makeDefault,
  });

/** Sign `account` in at the stand-in with the client `clientRef`, as a person's browser would. */
const signInWith = (account: string, clientRef?: string) =>
  Effect.gen(function* signIn() {
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(
      desk,
      account,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      clientRef
    );
    return yield* signIns.finish(provider.consent(url));
  });

const legacyApp = {
  client_id: "legacy-app",
  client_secret: "secret://DESK_CLIENT_SECRET",
  signs_in_at: AT,
};

test("an app without a secret signs in and renews by its id alone", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* publicApp() {
      yield* services.set(desk.id, desk);
      const from = provider.clientIds.length;
      const bare = provider.withoutSecret;
      const added = yield* addClientLive.handler({
        client_id: "public-app",
        name: "Public",
        suite: "desk",
      });
      yield* signInWith("main", added.client_ref);
      const signedIn = askedSince(from);
      const { refreshes } = provider;
      const { answer, asked } = yield* renewed("main");
      return {
        asked,
        bare: provider.withoutSecret - bare,
        refreshes: provider.refreshes - refreshes,
        signedIn,
        status: answer.status,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), JSON.stringify(exit));
  assert.deepEqual(exit.value, {
    asked: ["public-app:"],
    // Not even an empty one.
    bare: 2,
    refreshes: 1,
    signedIn: ["public-app:"],
    status: 200,
  });
});

test.each([
  ["without a secret", { no_secret: true }, {}, ""],
  [
    "without a secret, given one",
    { no_secret: true },
    { secret: { pasted: "new-secret" } },
    "new-secret",
  ],
  ["with one", {}, {}, "old-secret"],
] as const)(
  "an app changed to another where apps are made %s leaves the right secret",
  async (_what, from, given, secret) => {
    provider.person = ADA;
    const { run } = worldOf();
    const exit = await run(
      Effect.gen(function* swapped() {
        yield* services.set(desk.id, {
          ...desk,
          connecting: {
            app_from: { url: "https://example.com/apps", ...from },
          },
        });
        const added = yield* add("Work", "first-app", "old-secret");
        yield* updateClientLive.handler({
          client_id: "second-app",
          client_ref: added.client_ref,
          suite: "desk",
          ...given,
        });
        const at = provider.clientIds.length;
        yield* signInWith("main", added.client_ref);
        return askedSince(at);
      })
    );
    assert.ok(Exit.isSuccess(exit), JSON.stringify(exit));
    assert.deepEqual(exit.value, [`second-app:${secret}`]);
  }
);

test("the client kept before names is read as Default, renews as before, and reading it writes nothing", async () => {
  provider.person = ADA;
  const { run, world } = worldOf();
  world.secrets.set("DESK_CLIENT_SECRET", "legacy-secret");
  const exit = await run(
    Effect.gen(function* legacy() {
      yield* services.set(desk.id, desk);
      yield* operatorClients.set("desk", legacyApp);
      const { record } = yield* connect(provider, "main", desk);
      // An account from before refs names only its client id.
      world.changeAccount(
        "desk",
        "main",
        ({ client_ref: _ref, ...old }) => old
      );
      const listed = yield* listClientsLive.handler({});
      const again = yield* listClientsLive.handler({});
      const writtenAfterReads = world.records("connect.oauth-clients").length;
      const first = yield* renewed("main");
      const migrated = yield* findAccount("desk", "main");
      assert.equal(migrated.client_ref, LEGACY_REF);
      // Another client added: the suite's record is written, the old client moves into it whole.
      yield* add("Home", "home-app", "home-secret");
      const stored = yield* clientsOf("desk");
      const second = yield* renewed("main");
      return {
        again,
        first,
        listed,
        record,
        second,
        stored,
        writtenAfterReads,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, first, listed, record, second, stored, writtenAfterReads } =
    exit.value;
  assert.equal(record.client_id, "legacy-app");
  assert.equal(record.client_ref, LEGACY_REF);
  const row = listed.clients.find(({ suite }) => suite === "desk");
  assert.equal(row?.name, "Default");
  assert.equal(row?.client_ref, LEGACY_REF);
  assert.equal(row?.default, true);
  assert.equal(row?.secret_set, true);
  assert.deepEqual(row?.accounts_bound, ["main"]);
  assert.deepEqual(again, listed, "reading twice reads the same");
  assert.equal(writtenAfterReads, 0, "reading wrote nothing");
  assert.deepEqual(first.asked, ["legacy-app:legacy-secret"]);
  assert.equal(first.answer.status, 200);
  // The same client, the same secret reference, still the default.
  assert.equal(stored.clients[0]?.client_ref, LEGACY_REF);
  assert.deepEqual(
    stored.clients.find(({ client_ref }) => client_ref === LEGACY_REF),
    { ...legacyApp, client_ref: LEGACY_REF, name: "Default" }
  );
  assert.deepEqual(second.asked, ["legacy-app:legacy-secret"]);
  // The old record is left as it was, for a connect from before names.
  assert.equal(world.records("connect.operator-clients").length, 1);
});

test("two named clients: each account signs in with its own and renews with it alone", async () => {
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* two() {
      yield* services.set(desk.id, desk);
      const work = yield* add("Work", "work-app", "work-secret");
      const home = yield* add("Home", "home-app", "home-secret");
      provider.person = ADA;
      const a = yield* signInWith("a");
      const tokenA = provider.accessToken;
      provider.person = BEA;
      const { attempt, page, query } = yield* posted({
        account: "b",
        client_ref: home.client_ref,
        service: "desk",
      });
      assert.equal(query.client_ref, home.client_ref);
      const location = page.headers?.location;
      assert.ok(location !== undefined);
      const b = yield* (yield* SignIns).finish(provider.consent(location));
      yield* expectEnded(attempt, desk.id, { account: "b" });
      const tokenB = provider.accessToken;
      const renewA = yield* renewed("a", tokenA);
      const renewB = yield* renewed("b", tokenB);
      const rows = (yield* listClientsLive.handler({})).clients;
      return { a, b, home, renewA, renewB, rows, work };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { a, b, home, renewA, renewB, rows, work } = exit.value;
  assert.equal(work.default, true, "the first client is the default");
  assert.equal(home.default, false);
  assert.equal(a.record.client_ref, work.client_ref);
  assert.equal(a.record.client_id, "work-app");
  assert.equal(b.record.client_ref, home.client_ref);
  assert.equal(b.record.client_id, "home-app");
  assert.deepEqual(renewA.asked, ["work-app:work-secret"]);
  assert.deepEqual(renewB.asked, ["home-app:home-secret"]);
  const bound = Object.fromEntries(
    rows.flatMap((row) =>
      row.suite === "desk" ? [[row.name, row.accounts_bound]] : []
    )
  );
  assert.deepEqual(bound, { Home: ["b"], Work: ["a"] });
});

test("a missing client ends the attempt and the retry keeps the same choice", async () => {
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* missing() {
      yield* services.set(desk.id, desk);
      yield* add("Work", "work-app", "work-secret");
      const { attempt, page } = yield* posted({
        account: "b",
        client_ref: "missing",
        service: desk.id,
      });
      assert.equal(page.status_code, 502);
      assert.match(page.body, /client_ref=missing/u);
      yield* expectEnded(attempt, desk.id, { key: "sign-in.client-not-set" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a default change and secret rotation keep three accounts on their own clients", async () => {
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* rotation() {
      yield* services.set(desk.id, desk);
      yield* add("Work", "work-app", "work-secret");
      const home = yield* add("Home", "home-app", "home-secret");
      provider.person = ADA;
      yield* signInWith("a");
      const tokenA = provider.accessToken;
      provider.person = BEA;
      yield* signInWith("b", home.client_ref);
      const tokenB = provider.accessToken;
      const changed = yield* updateClientLive.handler({
        client_ref: home.client_ref,
        name: "Personal",
        make_default: true,
        secret: { pasted: "new-secret" },
        suite: "desk",
      });
      provider.person = { email: "cam@example.com", id: "u-3" };
      const third = yield* signInWith("c");
      const tokenC = provider.accessToken;
      const refused = yield* Effect.exit(
        removeClientLive.handler({
          client_ref: home.client_ref,
          suite: "desk",
        })
      );
      const a = yield* renewed("a", tokenA);
      const b = yield* renewed("b", tokenB);
      const c = yield* renewed("c", tokenC);
      const { clients } = yield* listClientsLive.handler({});
      return { a, b, c, clients, changed, third, refused };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { a, b, c, clients, changed, third, refused } = exit.value;
  assert.equal(changed.client_ref, third.record.client_ref);
  assert.equal(changed.default, true);
  assert.deepEqual(
    clients.map((row) => [row.name, row.accounts_bound]),
    [
      ["Personal", ["b", "c"]],
      ["Work", ["a"]],
    ]
  );
  const why = failure(refused);
  assert.equal(why._tag, "ServiceRejected");
  assert.match(why.message, /2 accounts signed in with this client/u);
  assert.deepEqual(a.asked, ["work-app:work-secret"]);
  assert.deepEqual(b.asked, ["home-app:new-secret"]);
  assert.deepEqual(c.asked, ["home-app:new-secret"]);
});

test("a revoked grant is tried with its own client before the account needs a sign-in", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* revoked() {
      yield* services.set(desk.id, desk);
      yield* add("Work", "work-app", "work-secret");
      const home = yield* add("Home", "home-app", "home-secret");
      yield* signInWith("b", home.client_ref);
      const from = provider.clientIds.length;
      provider.revoked = true;
      try {
        const result = yield* Effect.exit(get("b"));
        return { result, asked: askedSince(from) };
      } finally {
        provider.revoked = false;
      }
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.result)._tag, "SignInRequired");
  assert.deepEqual(exit.value.asked, ["home-app:home-secret"]);
});

test("a sign-in in flight keeps its client when the default changes and when the client is edited", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* inFlight() {
      yield* services.set(desk.id, desk);
      const work = yield* add("Work", "work-app", "work-secret");
      const home = yield* add("Home", "home-app", "home-secret");
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(desk, "c");
      // Meanwhile: another default, and the client renamed with a new secret.
      yield* updateClientLive.handler({
        client_ref: home.client_ref,
        make_default: true,
        suite: "desk",
      });
      yield* updateClientLive.handler({
        client_ref: work.client_ref,
        name: "Work renamed",
        secret: { pasted: "work-secret-2" },
        suite: "desk",
      });
      const from = provider.clientIds.length;
      const { record } = yield* signIns.finish(provider.consent(url));
      const exchanged = askedSince(from);
      provider.person = BEA;
      const next = yield* signInWith("d");
      return { exchanged, next, record, url, work, home };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { exchanged, next, record, url, work, home } = exit.value;
  assert.equal(new URL(url).searchParams.get("client_id"), "work-app");
  assert.equal(record.client_ref, work.client_ref);
  assert.equal(record.client_id, "work-app");
  assert.deepEqual(exchanged, ["work-app:work-secret-2"]);
  assert.equal(
    next.record.client_ref,
    home.client_ref,
    "a new sign-in uses the new default"
  );
});

test("a client lost after exchange leaves no account bound to a missing client", async () => {
  provider.person = ADA;
  const { run, world } = worldOf();
  const exit = await run(
    Effect.gen(function* interrupted() {
      yield* services.set(desk.id, desk);
      yield* add("Work", "work-app", "work-secret");
      world.afterWrite = (name) => {
        if (name === tokenName("desk", "a")) {
          world.afterWrite = undefined;
          world.lose("connect.oauth-clients");
        }
      };
      return yield* Effect.exit(signInWith("a"));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value)._tag, "SignInFailed");
  assert.equal(world.records("connect.accounts").length, 0);
});

test("a name-only edit changes the name alone; a secret edit renews with the new secret", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* edits() {
      yield* services.set(desk.id, desk);
      const work = yield* add("Work", "work-app", "work-secret");
      const ref = work.client_ref;
      yield* signInWith("a");
      const [before] = (yield* clientsOf("desk")).clients;
      const renamed = yield* updateClientLive.handler({
        client_ref: ref,
        name: "Office",
        suite: "desk",
      });
      const [afterName] = (yield* clientsOf("desk")).clients;
      yield* updateClientLive.handler({
        client_ref: ref,
        secret: { pasted: "work-secret-2" },
        suite: "desk",
      });
      const renewal = yield* renewed("a");
      return { afterName, before, renamed, renewal };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterName, before, renamed, renewal } = exit.value;
  assert.equal(renamed.name, "Office");
  assert.equal(renamed.client_id, "work-app");
  assert.equal(renamed.default, true);
  assert.ok(before !== undefined && afterName !== undefined);
  const { name: _n1, updated_at: _u1, ...was } = before;
  const { name: _n2, updated_at: _u2, ...is } = afterName;
  assert.deepEqual(is, was, "nothing but the name changed");
  assert.deepEqual(renewal.asked, ["work-app:work-secret-2"]);
  assert.equal(renewal.answer.status, 200);
});

test("a client id changes only on a client no account signed in with; a bound client cannot be removed", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* identity() {
      yield* services.set(desk.id, desk);
      const work = yield* add("Work", "work-app", "work-secret");
      const spare = yield* add("Spare", "spare-app", "spare-secret");
      yield* signInWith("a");
      const idBound = yield* Effect.exit(
        updateClientLive.handler({
          client_id: "other-app",
          client_ref: work.client_ref,
          suite: "desk",
        })
      );
      const removeBound = yield* Effect.exit(
        removeClientLive.handler({
          client_ref: work.client_ref,
          suite: "desk",
        })
      );
      const moved = yield* updateClientLive.handler({
        client_id: "spare-app-2",
        client_ref: spare.client_ref,
        suite: "desk",
      });
      const removed = yield* removeClientLive.handler({
        client_ref: spare.client_ref,
        suite: "desk",
      });
      const renewal = yield* renewed("a");
      return {
        idBound,
        moved,
        removeBound,
        removed,
        renewal,
        stored: yield* clientsOf("desk"),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { idBound, moved, removeBound, removed, renewal, stored } = exit.value;
  const idRefusal = failure(idBound);
  assert.equal(idRefusal._tag, "ServiceRejected");
  assert.match(idRefusal.message, /1 account signed in with this client/u);
  assert.match(idRefusal.message, /add a new client/u);
  const removeRefusal = failure(removeBound);
  assert.match(removeRefusal.message, /1 account signed in with this client/u);
  assert.equal(moved.client_id, "spare-app-2");
  assert.equal(removed.suite, "desk");
  assert.deepEqual(
    stored.clients.map(({ client_id, name }) => [name, client_id]),
    [["Work", "work-app"]]
  );
  assert.deepEqual(renewal.asked, ["work-app:work-secret"]);
});

test("an account whose client is gone needs a sign-in that says so, and never renews with another", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* gone() {
      yield* services.set(desk.id, desk);
      const work = yield* add("Work", "work-app", "work-secret");
      const home = yield* add("Home", "home-app", "home-secret");
      yield* signInWith("a", home.client_ref);
      // Home is taken out of the suite's record behind connect's back (a store edited by hand).
      const current = yield* clientsOf("desk");
      yield* call(stateSet, {
        key: "desk",
        scope: "connect.oauth-clients",
        value: {
          ...current,
          clients: current.clients.filter(
            ({ client_ref }) => client_ref !== home.client_ref
          ),
        },
      });
      const from = provider.clientIds.length;
      provider.expireAccessToken();
      const result = yield* Effect.exit(get("a"));
      const asked = askedSince(from);
      const account = yield* findAccount("desk", "a");
      // Signing in again names no client: refused, since its own is gone.
      const reconnect = yield* Effect.exit(
        (yield* SignIns).begin(desk, "a", [], undefined, undefined, true)
      );
      // Picked by the person: that client.
      const picked = yield* (yield* SignIns).begin(
        desk,
        "a",
        [],
        undefined,
        undefined,
        true,
        undefined,
        work.client_ref
      );
      return { account, asked, picked, reconnect, result };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, asked, picked, reconnect, result } = exit.value;
  assert.equal(failure(result)._tag, "SignInRequired");
  assert.deepEqual(asked, [], "no other client was asked");
  assert.equal(account.status, "needs_sign_in");
  assert.match(
    fromSaying(account.reason).text,
    /OAuth client this account signed in with is no longer set for Desk/u
  );
  const refused = failure(reconnect);
  assert.equal(refused.kind, "not_set_up");
  assert.match(refused.reason, /no longer set for Desk/u);
  assert.equal(new URL(picked).searchParams.get("client_id"), "work-app");
});

/** The suite's stored record, as the state worker holds it. */
const storedOf = (world: ReturnType<typeof makeWorld>) =>
  JSON.stringify(world.records("connect.oauth-clients"));

test("an edit that loses its compare-and-set, or whose store fails, leaves the client exactly as it was", async () => {
  const mode = { swap: "pass" };
  const { run, world } = worldOf({}, ({ functionId, payload }, proceed) => {
    if (
      functionId !== stateSwap.id ||
      !inScope("connect.oauth-clients")(payload)
    ) {
      return proceed;
    }
    if (mode.swap === "lose") {
      return Effect.succeed({ swapped: false });
    }
    return mode.swap === "fail"
      ? Effect.fail(
          new CallFailed({
            code: "invocation_failed",
            functionId,
            message: "state backend away",
          })
        )
      : proceed;
  });
  const exit = await run(
    Effect.gen(function* failing() {
      yield* services.set(desk.id, desk);
      const work = yield* add("Work", "work-app", "work-secret");
      const ref = work.client_ref;
      const before = storedOf(world);
      mode.swap = "lose";
      const lost = yield* Effect.exit(
        updateClientLive.handler({
          client_ref: ref,
          name: "Lost",
          suite: "desk",
        })
      );
      const afterLost = storedOf(world);
      mode.swap = "fail";
      const failed = yield* Effect.exit(
        updateClientLive.handler({
          client_id: "other-app",
          client_ref: ref,
          suite: "desk",
        })
      );
      const afterFailed = storedOf(world);
      mode.swap = "pass";
      world.storeDown = true;
      const unkept = yield* Effect.exit(
        updateClientLive.handler({
          client_ref: ref,
          secret: { pasted: "never-kept" },
          suite: "desk",
        })
      );
      world.storeDown = false;
      const afterUnkept = storedOf(world);
      const taken = yield* Effect.exit(add("work", "work-2", "work-secret-2"));
      return {
        afterFailed,
        afterLost,
        afterTaken: storedOf(world),
        afterUnkept,
        before,
        failed,
        lost,
        taken,
        unkept,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const v = exit.value;
  assert.match(failure(v.lost).message, /kept changing meanwhile/u);
  assert.match(failure(v.failed).message, /could not be changed/u);
  assert.equal(String(v.failed).includes("state backend away"), false);
  assert.match(failure(v.unkept).message, /could not be kept/u);
  assert.match(
    failure(v.taken).message,
    /already has an OAuth client with that name/u
  );
  for (const after of [
    v.afterLost,
    v.afterFailed,
    v.afterUnkept,
    v.afterTaken,
  ]) {
    assert.equal(after, v.before);
  }
});

test("a client's secret never reaches an answer, a failure, a wide event or a log", async () => {
  const MARK = "very-secret-client-value";
  const events: unknown[] = [];
  const logs: string[] = [];
  const world = makeWorld({
    caller: { worker: "browser:console-1" },
    onEvent: (event) => {
      events.push(event);
    },
    onLog: (_level, message) => {
      logs.push(message);
    },
  });
  const live = Layer.mergeAll(
    serve(addClientLive),
    serve(updateClientLive),
    serve(listClientsLive)
  ).pipe(Layer.provideMerge(world.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* secretKept() {
      yield* services.set(desk.id, desk);
      const added = yield* call(addClient, {
        client_id: "work-app",
        name: "Work",
        secret: { pasted: `${MARK}-1` },
        suite: "desk",
      });
      const changed = yield* call(updateClient, {
        client_ref: added.client_ref,
        secret: { pasted: `${MARK}-2` },
        suite: "desk",
      });
      const refused = yield* Effect.exit(
        call(addClient, {
          client_id: "work-app",
          name: "Work",
          secret: { pasted: `${MARK}-3` },
          suite: "desk",
        })
      );
      const listed = yield* call(listClients, {});
      return { added, changed, listed, refused };
    }).pipe(Effect.provide(live))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value.refused));
  const seen = JSON.stringify({ events, logs, value: exit.value });
  assert.ok(events.length > 0, "wide events were seen");
  assert.equal(seen.includes(MARK), false);
  assert.equal(String(exit.value.refused).includes(MARK), false);
  // Kept, under connect's own names, with connect as their only reader.
  assert.deepEqual([...world.secrets.values()].toSorted(), [
    `${MARK}-1`,
    `${MARK}-2`,
  ]);
});

const setDesk = (clientId: string) =>
  setClientLive.handler({
    client_id: clientId,
    client_secret: "secret://DESK_CLIENT_SECRET",
    service: "desk",
  });

test("connect::clients::set still sets the default client, and never replaces one an account signed in with", async () => {
  provider.person = ADA;
  const { run, world } = worldOf();
  world.secrets.set("DESK_CLIENT_SECRET", "first-secret");
  const exit = await run(
    Effect.gen(function* setting() {
      yield* services.set(desk.id, desk);
      const first = yield* setDesk("first-app");
      // Only an explicit edit changes an unused client's ID in place.
      const moved = yield* updateClientLive.handler({
        client_ref: first.client_ref,
        client_id: "first-app-2",
        suite: "desk",
      });
      yield* connect(provider, "main", desk);
      // Bound now: a new id is a new default client beside it.
      const second = yield* setClientLive.handler({
        client_id: "second-app",
        service: "desk",
      });
      // The same id again: that client, made the default.
      const again = yield* setDesk("first-app-2");
      const renewal = yield* renewed("main");
      return {
        again,
        first,
        moved,
        renewal,
        second,
        stored: yield* clientsOf("desk"),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, first, moved, renewal, second, stored } = exit.value;
  assert.equal(first.name, "Default");
  assert.equal(first.default, true);
  assert.equal(moved.client_ref, first.client_ref);
  assert.equal(moved.client_id, "first-app-2");
  assert.notEqual(second.client_ref, first.client_ref);
  assert.equal(second.name, "Default 2");
  assert.equal(second.secret_set, false);
  assert.equal(second.default, true);
  assert.equal(again.client_ref, first.client_ref);
  assert.equal(again.default, true);
  assert.deepEqual(
    stored.clients.map(({ client_id }) => client_id).toSorted(),
    ["first-app-2", "second-app"]
  );
  assert.deepEqual(renewal.asked, ["first-app-2:first-secret"]);
});

test("no overwrite loses a bound client: keep-secret, set and a re-registered suite all leave it renewing", async () => {
  provider.person = ADA;
  const { run } = worldOf();
  const exit = await run(
    Effect.gen(function* overwrites() {
      yield* registerServiceLive.handler(desk);
      const work = yield* add("Work", "work-app", "work-secret");
      yield* signInWith("a");
      // The page's old form, a new app with a pasted secret: added beside, not over, Work.
      yield* keepClientSecretLive.handler({
        client_id: "page-app",
        secret: "page-secret",
        service: "desk",
      });
      // The same client given again on the page: its secret replaced, its account kept.
      yield* keepClientSecretLive.handler({
        client_id: "work-app",
        secret: "work-secret-2",
        service: "desk",
      });
      // The service's worker registers its description again.
      yield* registerServiceLive.handler(desk);
      const renewal = yield* renewed("a");
      return { renewal, stored: yield* clientsOf("desk"), work };
    }).pipe(
      Effect.provideService(CurrentInvocation, {
        caller: { function: undefined, invocation: undefined, worker: desk.id },
        functionId: "connect::services::register",
        invocationId: "test",
        recognised: Effect.succeed("recognised" as const),
        within: undefined,
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { renewal, stored, work } = exit.value;
  assert.deepEqual(
    stored.clients.map(({ client_id }) => client_id).toSorted(),
    ["page-app", "work-app"]
  );
  assert.ok(
    stored.clients.some(({ client_ref }) => client_ref === work.client_ref)
  );
  assert.deepEqual(renewal.asked, ["work-app:work-secret-2"]);
});

/** A sign-in made somewhere else: its refresh token, which the stand-in takes with any client. */
const exported = async () => {
  provider.person = ADA;
  const world = makeWorld();
  const { close, run } = open(world);
  const made = await run(connect(provider, "main"));
  await close();
  assert.ok(Exit.isSuccess(made), String(made));
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ refresh_token: Schema.String }))
  )(world.secrets.get(tokenName("tasks", "main")) ?? "{}").refresh_token;
};

test("an import binds to the client it was issued to, and never sets or changes a client", async () => {
  const refreshToken = await exported();
  const { run, world } = worldOf();
  world.secrets.set("IMPORT_DESK_MAIN", refreshToken);
  world.secrets.set("IMPORT_DESK_OTHER", refreshToken);
  const exit = await run(
    Effect.gen(function* imported() {
      yield* services.set(desk.id, desk);
      yield* add("Work", "work-app", "work-secret");
      const home = yield* add("Home", "home-app", "home-secret");
      const before = yield* clientsOf("desk");
      const unknown = yield* Effect.exit(
        importLive.handler({
          client_id: "nobodys-app",
          refresh_token: "secret://IMPORT_DESK_OTHER",
          service: "desk",
        })
      );
      const afterRefused = yield* clientsOf("desk");
      const from = provider.clientIds.length;
      const account = yield* importLive.handler({
        client_id: "home-app",
        refresh_token: "secret://IMPORT_DESK_MAIN",
        service: "desk",
      });
      const importedWith = askedSince(from);
      const record = yield* findAccount("desk", account.account);
      const renewal = yield* renewed(account.account);
      return {
        afterRefused,
        before,
        home,
        importedWith,
        record,
        renewal,
        stored: yield* clientsOf("desk"),
        unknown,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const v = exit.value;
  const refused = failure(v.unknown);
  assert.equal(refused._tag, "SignInFailed");
  assert.equal(refused.kind, "not_set_up");
  assert.deepEqual(v.afterRefused, v.before, "a refused import set no client");
  assert.deepEqual(v.stored, v.before, "an import changed no client");
  assert.equal(v.record.client_ref, v.home.client_ref);
  assert.equal(v.record.client_id, "home-app");
  assert.deepEqual(v.importedWith, ["home-app:home-secret"]);
  assert.deepEqual(v.renewal.asked, ["home-app:home-secret"]);
});

test("an import after the old client was read as Default binds to it", async () => {
  const refreshToken = await exported();
  const { run, world } = worldOf();
  world.secrets.set("IMPORT_DESK_MAIN", refreshToken);
  world.secrets.set("DESK_CLIENT_SECRET", "legacy-secret");
  const exit = await run(
    Effect.gen(function* imported() {
      yield* services.set(desk.id, desk);
      yield* operatorClients.set("desk", legacyApp);
      const account = yield* importLive.handler({
        client_id: "legacy-app",
        refresh_token: "secret://IMPORT_DESK_MAIN",
        service: "desk",
      });
      return yield* findAccount("desk", account.account);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.client_ref, LEGACY_REF);
  assert.equal(world.records("connect.oauth-clients").length, 0);
});

/** connect::clients::add served on the engine stand-in, called by `worker` from outside. */
const addAs = async (worker: string) => {
  const world = makeWorld({ caller: { worker } });
  const live = serve(addClientLive).pipe(Layer.provideMerge(world.layer));
  return await Effect.runPromiseExit(
    Effect.gen(function* asCaller() {
      yield* services.set(desk.id, desk);
      return yield* call(addClient, {
        client_id: "work-app",
        name: "Work",
        suite: "desk",
      });
    }).pipe(Effect.provide(live))
  );
};

test("only connect's page may add a client: another worker and an agent's session are refused", async () => {
  const agent = failure(await addAs("harness"));
  assert.ok(agent._tag === "CallFailed" && agent.code === "denied");
  const other = failure(await addAs("gateway"));
  assert.ok(other._tag === "CallFailed" && other.code === "denied");
  const page = await addAs("browser:console-1");
  assert.ok(Exit.isSuccess(page), String(page));
  assert.equal(page.value.name, "Work");
});

test("an app added or changed is told to every open page by its suite alone, a refused one to nobody", async () => {
  const told: unknown[] = [];
  const { close, run } = open(
    makeWorld({}, (request, proceed) => {
      if (request.functionId === clientsChanged.id) {
        told.push(request.payload);
      }
      return proceed;
    })
  );
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* saving() {
      yield* services.set(desk.id, desk);
      const added = yield* addClientLive.handler({
        client_id: "example-app",
        name: "Example",
        secret: { pasted: "example-secret" },
        suite: desk.id,
      });
      assert.deepEqual(told, [{ suite: desk.id }]);
      yield* updateClientLive.handler({
        client_ref: added.client_ref,
        name: "Renamed",
        suite: desk.id,
      });
      yield* Effect.flip(
        addClientLive.handler({
          client_id: "another-app",
          name: "Renamed",
          suite: desk.id,
        })
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(told, [{ suite: desk.id }, { suite: desk.id }]);
});
