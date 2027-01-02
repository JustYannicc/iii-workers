// A service used through its site's own pages: web-sessions keeps the session and acts on the
// pages; connect keeps the account (name, default, suite, state) from web-sessions' list of
// accounts, makes one only where its session is, starts the sign-in, forgets the session with the
// account, and never sends a request for it.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { TestClock } from "effect/testing";
import {
  call as callWorker,
  CurrentInvocation,
  implement,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import {
  accountsOf,
  chosenDefault,
  modifyAccount,
  services,
} from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import {
  functionsList,
  webAccountsList,
  webForget,
  webSignIn,
  workersList,
} from "../src/callees.ts";
import type { WebState } from "../src/callees.ts";
import { checksFinished, webSignInFn } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  checkAccountsLive,
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { startPageLive } from "../src/routes.ts";
import {
  listServicesLive,
  registerServiceLive,
  whyNot as whyNotSaid,
} from "../src/services.ts";
import { applyWebState, reasonOf } from "../src/web-accounts.ts";
import { webCancelLive } from "../src/web-cancel.ts";
import { keepOpened, openBeforeRead } from "../src/web-open.ts";
import type { OpenBeforeRead } from "../src/web-open.ts";
import {
  reconcileWebAccounts,
  WEB_OBSERVER_ID,
  webAccountChangedLive,
} from "../src/web-reconcile.ts";
import {
  keepWaitingWebAccount,
  takeBackWaitingWebAccount,
  webClaimLive,
  webSessionLive,
  webSessionOf,
} from "../src/web-session-custody.ts";
import { webSignInLive } from "../src/web-sign-in.ts";
import { noteOf } from "../ui/src/look.ts";
import { snapshot, startSignIn, waitState } from "../ui/src/state.ts";
import { proven, suitesOf } from "../ui/src/suites.ts";
import { expectEnded, posted, expectWaiting } from "./attempt-checks.ts";
import { inScope, makeWorld, open, POSTED } from "./harness.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

const network: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id: "network",
  name: "Network",
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail");
  return found.error;
};

/** Run as this invocation: a caller the engine names, and the observer it is an activation of. */
const asInvocation =
  (worker: string, observer?: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::web-sessions::session",
      invocationId: "test",
      observer,
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const asWorker = (worker: string) => asInvocation(worker);

/** What iii's state worker answers a compare-and-set. */
const swapped = Schema.decodeUnknownOption(
  Schema.Struct({ swapped: Schema.Boolean })
);

/** A person asking to connect an account on connect's page: the only way a web account is made. */
const keepWaiting = (account: string) =>
  keepWaitingWebAccount(network, "network", account, false);

/** web-sessions asking where an account's session is kept, as a sign-in's first save does. */
const sessionOf = (account: string) =>
  webSessionLive
    .handler({ account, site: "network" })
    .pipe(asWorker("web-sessions"));

/** An account as a sign-in's first save leaves it: asked for on the page, its session placed. */
const keep = (account: string) =>
  Effect.andThen(keepWaiting(account), sessionOf(account));

const state = (
  account: string,
  said: WebState["state"],
  more: Partial<WebState> = {}
): WebState => ({ account, site: "network", state: said, ...more });

/** What a stand-in web-sessions serves, and what it was asked. */
interface Keeper {
  readonly accounts?: () => readonly WebState[];
  readonly asked?: unknown[];
  /** The first read of the list waits for this. */
  readonly firstRead?: Deferred.Deferred<true>;
  readonly read?: { count: number };
  readonly signIn?: "answers" | "fails";
  readonly beforeAnswer?: Effect.Effect<void>;
  readonly opened?: () => {
    tab: string;
    sign_in_id?: string;
    expires_at?: string;
  };
  readonly forgotten?: unknown[];
}

/**
 * web-sessions as the engine shows it: its list, sign-in and forget, served by a worker named
 * `host`, and what it was asked.
 */
const keeperAs = (
  host: string,
  {
    accounts = () => [],
    asked = [],
    firstRead,
    read = { count: 0 },
    signIn = "answers",
    beforeAnswer = Effect.void,
    opened = () => ({ tab: "t1" }),
    forgotten = [],
  }: Keeper
): Layer.Layer<never, never, IIIWorker> =>
  serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions: [webAccountsList.id, webSignIn.id, webForget.id].map(
          (id) => ({ function_id: id, worker_name: host })
        ),
      })
    ),
    implement(workersList, () =>
      Effect.succeed({ workers: [{ name: host, status: "connected" }] })
    ),
    implement(webAccountsList, () =>
      Effect.gen(function* listed() {
        read.count += 1;
        if (read.count === 1 && firstRead !== undefined) {
          yield* Deferred.await(firstRead);
        }
        return { accounts: accounts() };
      })
    ),
    implement(webSignIn, (input) =>
      Effect.suspend(() => {
        asked.push(input);
        return signIn === "answers"
          ? Effect.as(beforeAnswer, {
              how: "",
              state: "signing_in" as const,
              ...opened(),
            })
          : Effect.die(new Error("no answer"));
      })
    ),
    implement(webForget, (input) =>
      Effect.sync(() => {
        forgotten.push(input);
        return { forgotten: true };
      })
    )
  );

test("web-sessions' states keep connect's account: connected, then needing a person, announced as they change", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* inStep() {
      yield* services.set(network.id, network);
      yield* keep("work");
      const kept = yield* listAccountsLive.handler({});
      yield* applyWebState(state("work", "signing_in"));
      yield* applyWebState(state("work", "connected"));
      // Again connected: nothing new to announce.
      yield* applyWebState(state("work", "connected"));
      const connected = yield* listAccountsLive.handler({});
      yield* applyWebState(
        state("work", "needs_person", { why: "second_factor" })
      );
      const needs = yield* listAccountsLive.handler({});
      return { connected, kept, needs };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.kept.accounts[0]?.status, "needs_sign_in");
  const [connected] = exit.value.connected.accounts;
  assert.equal(connected?.status, "connected");
  assert.equal(connected?.default, true);
  // Its own person: web-sessions reads no one off a site.
  assert.deepEqual(connected?.identity, { id: "network:work", name: "work" });
  assert.deepEqual(connected?.services, ["network"]);
  const [needs] = exit.value.needs.accounts;
  assert.equal(needs?.status, "needs_sign_in");
  assert.equal(needs?.reason, reasonOf("second_factor").text);
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "needs_sign_in"]
  );
});

test("a sign-in that cannot renew itself says when it ends, until one that can takes its place", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* ending() {
      yield* services.set(network.id, network);
      yield* keep("work");
      const listed = listAccountsLive
        .handler({})
        .pipe(Effect.map(({ accounts }) => accounts[0]));
      const ends_at = "2099-01-01T12:00:00.000Z";
      yield* applyWebState(
        state("work", "connected", {
          checked_at: "2026-02-01T00:00:00.000Z",
          ends_at,
        })
      );
      const said = yield* listed;
      yield* applyWebState(
        state("work", "connected", { checked_at: "2026-02-02T00:00:00.000Z" })
      );
      return { renewed: yield* listed, said };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.said?.status, "connected");
  assert.equal(exit.value.said.ends?.at, "2099-01-01T12:00:00.000Z");
  assert.equal(exit.value.said.ends.soon, false);
  assert.equal(exit.value.renewed?.status, "connected");
  assert.equal(exit.value.renewed.ends, undefined);
});

test("checks web-sessions could not finish show as connect's own do, tell an open page, and go with the next that finishes", async () => {
  let reread = 0;
  const world = makeWorld({}, ({ functionId }, proceed) => {
    reread += functionId === checksFinished.id ? 1 : 0;
    return proceed;
  });
  const { close, run } = open(world);
  const at = "2026-01-01T00:00:00.000Z";
  const since = "2026-01-02T00:00:00.000Z";
  const row = Effect.gen(function* listed() {
    return (yield* listAccountsLive.handler({})).accounts[0];
  });
  const keptSince = accountsOf().pipe(
    Effect.map(([record]) => record?.web_missed_since)
  );
  const exit = await run(
    Effect.gen(function* missed() {
      yield* services.set(network.id, network);
      yield* keep("work");
      const says = (more: Partial<WebState>, said = "connected" as const) =>
        applyWebState(state("work", said, { checked_at: at, ...more }));
      yield* says({});
      const fine = yield* row;
      yield* says({ check_missed: { since } });
      const away = yield* row;
      const kept = yield* keptSince;
      // Read again over the day, every ten minutes: nothing new, so no page reads again.
      yield* Effect.repeat(says({ check_missed: { since } }), { times: 143 });
      const day = reread;
      // Listed again by a web-sessions from before the field, or once a check finished.
      yield* says({});
      const back = yield* row;
      yield* says({ check_missed: { since } });
      yield* applyWebState(
        state("work", "needs_person", { checked_at: since, why: "signed_out" })
      );
      return {
        away,
        back,
        day,
        fine,
        kept,
        last: yield* keptSince,
        out: yield* row,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { away, back, day, fine, kept, last, out } = exit.value;
  assert.equal(day, 1, "a day of missed checks has every open page read once");
  assert.equal(fine?.proof, "proved");
  assert.equal(away?.status, "connected");
  assert.equal(away.check_pending, true);
  assert.equal(away.proof, "unreachable");
  assert.equal(away.proved_at, at, "when a check last finished");
  assert.equal(kept, since);
  assert.equal(reread, 3, "each time they began or stopped being missed");
  assert.equal(JSON.stringify(away).includes(since), false);
  assert.deepEqual(back, fine);
  assert.equal(out?.status, "needs_sign_in");
  assert.equal(out.check_pending, undefined);
  assert.equal(last, undefined);
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "needs_sign_in"],
    "nobody is told that the account changed"
  );
});

const once: Pick<WebState, "checked_at"> = {
  checked_at: "2026-01-01T00:00:00.000Z",
};
const never: typeof once = {};
for (const [when, finished, isProven] of [
  ["never had a finished check", never, false],
  ["had one", once, true],
] as const) {
  test(`a website account that ${when} and misses one ${isProven ? "stays" : "is not called"} Connected`, async () => {
    const { close, run } = open(makeWorld());
    const exit = await run(
      Effect.gen(function* missing() {
        yield* services.set(network.id, network);
        yield* keep("work");
        yield* applyWebState(
          state("work", "connected", {
            ...finished,
            check_missed: { since: "2026-01-02T00:00:00.000Z" },
          })
        );
        const { accounts } = yield* listAccountsLive.handler({});
        const listed = yield* listServicesLive.handler({});
        return { accounts, suites: suitesOf(listed.services, accounts) };
      })
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    const [account] = exit.value.accounts;
    assert.equal(account?.status, "connected");
    assert.equal(account.proof, "unreachable");
    assert.equal(account.proved_at, finished.checked_at);
    const [row] =
      exit.value.suites.find(({ id }) => id === network.id)?.accounts ?? [];
    assert.ok(row !== undefined);
    assert.equal(proven(row), isProven);
  });
}

test("that web-sessions still looks at a signed-out account again is kept until it says no more, and announces nothing", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const at = "2026-01-02T00:00:00.000Z";
  const kept = accountsOf().pipe(
    Effect.map(([record]) => record?.web_looks_again)
  );
  const exit = await run(
    Effect.gen(function* looking() {
      yield* services.set(network.id, network);
      yield* keep("work");
      const out = (more: Partial<WebState>) =>
        applyWebState(
          state("work", "needs_person", {
            checked_at: at,
            why: "signed_out",
            ...more,
          })
        );
      yield* applyWebState(
        state("work", "connected", { checked_at: "2026-01-01T00:00:00.000Z" })
      );
      yield* out({ looks_again: true });
      const first = yield* kept;
      const { accounts } = yield* listAccountsLive.handler({});
      // No look is left: the same sign-out, without the field an older web-sessions never sends.
      yield* out({});
      const over = yield* kept;
      yield* out({ looks_again: true });
      yield* applyWebState(
        state("work", "connected", { checked_at: "2026-01-03T00:00:00.000Z" })
      );
      return { accounts, back: yield* kept, first, over };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accounts, back, first, over } = exit.value;
  assert.equal(first, true);
  assert.equal(accounts[0]?.status, "needs_sign_in", "at once, as ever");
  assert.equal(JSON.stringify(accounts).includes("looks_again"), false);
  assert.equal(over, undefined);
  assert.equal(back, undefined);
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "needs_sign_in", "connected"]
  );
});

test("a state never makes an account, an older one changes nothing, and a removed account stays removed", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* onlyKept() {
      yield* services.set(network.id, network);
      // Not an account connect keeps; a name connect cannot hold; a site no service uses.
      yield* applyWebState(state("ghost", "connected"));
      yield* applyWebState(state("my_work", "connected"));
      yield* applyWebState({
        account: "x",
        site: "elsewhere",
        state: "connected",
      });
      const none = yield* listAccountsLive.handler({});
      yield* keep("work");
      yield* applyWebState(
        state("work", "connected", { checked_at: "2026-02-01T00:00:00.000Z" })
      );
      // Older than what connect kept: left as it is.
      yield* applyWebState(
        state("work", "needs_person", {
          checked_at: "2026-01-01T00:00:00.000Z",
          why: "signed_out",
        })
      );
      const kept = yield* listAccountsLive.handler({});
      yield* removeAccountLive
        .handler({ account: "work", service: "network" })
        .pipe(Effect.provide(keeperAs("web-sessions", {})));
      // A state that was on its way when the account was removed.
      yield* applyWebState(
        state("work", "connected", { checked_at: "2026-03-01T00:00:00.000Z" })
      );
      const removed = yield* listAccountsLive.handler({});
      return { kept, none, removed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.none.accounts, []);
  assert.equal(exit.value.kept.accounts[0]?.status, "connected");
  assert.deepEqual(exit.value.removed.accounts, []);
});

/** The start page for an account of the network site, sent as this request. */
const page = (
  account: string,
  sent: { headers: Record<string, string>; method?: string }
) =>
  startPageLive.handler({
    ...sent,
    query_params: { account, service: "network" },
  });

test("a link only asks; the page's own button makes the account and starts the sign-in, only through a keeper, and takes it back when that fails", async () => {
  const { close, run } = open(makeWorld());
  const pressed = POSTED;
  const exit = await run(
    Effect.gen(function* start() {
      yield* services.set(network.id, network);
      const linked = yield* page("work", { headers: {} }).pipe(
        Effect.provide(keeperAs("web-sessions", {}))
      );
      const afterLink = yield* listAccountsLive.handler({});
      // A sign-in served by another worker: nothing asked, nothing made, nothing of its shown.
      const impostor = yield* page("work", pressed).pipe(
        Effect.provide(keeperAs("stranger", {}))
      );
      const afterImpostor = yield* listAccountsLive.handler({});
      const started = yield* page("work", pressed).pipe(
        Effect.provide(keeperAs("web-sessions", {}))
      );
      const kept = yield* listAccountsLive.handler({});
      // The keeper not answering: the account the button made is taken back.
      const down = yield* page("home", pressed).pipe(
        Effect.provide(keeperAs("web-sessions", { signIn: "fails" }))
      );
      const afterDown = yield* listAccountsLive.handler({});
      return {
        afterDown,
        afterImpostor,
        afterLink,
        down,
        impostor,
        kept,
        linked,
        started,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const {
    afterDown,
    afterImpostor,
    afterLink,
    down,
    impostor,
    kept,
    linked,
    started,
  } = exit.value;
  assert.match(linked.body, /Connect Network\?/u);
  assert.deepEqual(afterLink.accounts, []);
  assert.equal(impostor.status_code, 502);
  assert.match(impostor.body, /is not running/u);
  assert.deepEqual(afterImpostor.accounts, []);
  assert.equal(started.status_code, 200);
  assert.match(started.body, /Finish signing in to Network/u);
  assert.match(started.body, /Browser app/u);
  assert.equal(kept.accounts[0]?.account, "work");
  assert.equal(kept.accounts[0]?.status, "needs_sign_in");
  assert.equal(down.status_code, 502);
  assert.deepEqual(
    afterDown.accounts.map((each) => each.account),
    ["work"]
  );
});

test("removing the account deletes its session, then has a keeper forget it; requests and checks leave it alone", async () => {
  const forgotten: unknown[] = [];
  const told: unknown[] = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* lifecycle() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* applyWebState(state("work", "connected"));
      const call = yield* Effect.exit(
        requestLive.handler({
          method: "GET",
          path: "/feed",
          service: "network",
        })
      );
      const checked = yield* checkAccountsLive.handler({ force: true });
      // The session cannot be deleted: nothing is removed, and the account says why.
      world.storeDown = true;
      const refused = yield* Effect.exit(
        removeAccountLive
          .handler({ account: "work", service: "network" })
          .pipe(Effect.provide(keeperAs("web-sessions", { forgotten })))
      );
      world.storeDown = false;
      // A newer list still saying connected does not wipe the mark.
      yield* applyWebState(state("work", "connected"));
      const stayed = yield* listAccountsLive.handler({});
      const sessionStayed = world.secrets.has("connect.web.network.work");
      // Only a keeper is told: forget served by another worker hears no account's name.
      yield* keep("home");
      yield* removeAccountLive
        .handler({ account: "home", service: "network" })
        .pipe(Effect.provide(keeperAs("stranger", { forgotten: told })));
      // A keeper asks for the session just after it was deleted, while the record is still there.
      yield* sessionOf("work");
      world.afterRemove = (name) => {
        world.afterRemove = undefined;
        world.secrets.set(name, "{}");
        world.readersOf.set(name, ["web-sessions"]);
      };
      const removed = yield* removeAccountLive
        .handler({ account: "work", service: "network" })
        .pipe(Effect.provide(keeperAs("web-sessions", { forgotten })));
      const left = yield* listAccountsLive.handler({});
      return { call, checked, left, refused, removed, sessionStayed, stayed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const blocked = failure(exit.value.call);
  assert.equal(blocked._tag, "RequestRefused");
  assert.match(blocked.message, /used through its own pages/u);
  assert.deepEqual(exit.value.checked, {
    checked: [],
    needs_sign_in: [],
    unreachable: [],
  });
  assert.equal(failure(exit.value.refused)._tag, "ServiceUnavailable");
  const [stayed] = exit.value.stayed.accounts;
  assert.equal(stayed?.status, "needs_sign_in");
  assert.ok(stayed?.services !== undefined);
  assert.match(stayed.reason ?? "", /could not be removed/u);
  assert.equal(exit.value.sessionStayed, true);
  assert.deepEqual(told, []);
  assert.equal(exit.value.removed.account, "work");
  assert.deepEqual(forgotten, [{ account: "work", site: "network" }]);
  assert.deepEqual(exit.value.left.accounts, []);
  assert.equal(world.secrets.has("connect.web.network.work"), false);
});

test("a web service is offered as one, and hands nothing to another worker", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* described() {
      yield* registerServiceLive.handler(network);
      const listed = yield* listServicesLive.handler({});
      const delivering = yield* Effect.exit(
        registerServiceLive.handler({
          ...network,
          deliver: { secret: "NETWORK_TOKEN", worker: "other" },
          id: "network-2",
        })
      );
      return { delivering, listed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.listed.services[0]?.takes, "web");
  assert.match(
    failure(exit.value.delivering).message,
    /stays in web-sessions/u
  );
});

test("a first sign-in that did not go through is kept, its reason stays current, and a payment changes nothing", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* lifecycle() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* applyWebState(state("home", "needs_person", { why: "captcha" }));
      yield* applyWebState(
        state("home", "needs_person", { why: "second_factor" })
      );
      yield* keep("work");
      yield* applyWebState(state("work", "connected"));
      yield* applyWebState(
        state("work", "needs_person", { why: "payment_confirmation" })
      );
      return yield* listAccountsLive.handler({});
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const byName = new Map(
    exit.value.accounts.map((account) => [account.account, account])
  );
  assert.equal(byName.get("work")?.status, "connected");
  assert.equal(byName.get("home")?.status, "needs_sign_in");
  assert.equal(byName.get("home")?.reason, reasonOf("second_factor").text);
});

test("a link does not sign a connected account in again; the page's own button does", async () => {
  const asked: unknown[] = [];
  const { close, run } = open(makeWorld());
  const signIn = keeperAs("web-sessions", { asked });
  const exit = await run(
    Effect.gen(function* again() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* applyWebState(state("work", "connected"));
      const query = { account: "work", service: "network" };
      const linked = yield* startPageLive
        .handler({
          headers: { "sec-fetch-site": "cross-site" },
          query_params: query,
        })
        .pipe(Effect.provide(signIn));
      const pressed = yield* startPageLive
        .handler({
          ...POSTED,
          query_params: { ...query, again: "1" },
        })
        .pipe(Effect.provide(signIn));
      return { linked, pressed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(exit.value.linked.body, /Sign in to Network again\?/u);
  assert.match(exit.value.linked.body, /name="again" value="1"/u);
  assert.match(exit.value.pressed.body, /Finish signing in to Network/u);
  assert.deepEqual(asked, [{ account: "work", again: true, site: "network" }]);
});

test("a suite is used through a site's own pages or not at all: neither kind joins or replaces the other", async () => {
  const { close, run } = open(makeWorld());
  // The same site's worker, with a key it once signed in with.
  const keyed: Service = {
    api: { base_url: "https://network.example.com" },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    id: "network",
    name: "Network",
  };
  const keyedChat: Service = {
    ...keyed,
    id: "chat",
    suite: { id: "network", name: "Network" },
  };
  const exit = await run(
    Effect.gen(function* kinds() {
      yield* registerServiceLive.handler(keyed).pipe(asWorker("network"));
      // A web service in place of the key one, under the same id.
      const replaced = yield* Effect.exit(
        registerServiceLive.handler(network).pipe(asWorker("network"))
      );
      yield* services.remove(keyed.id);
      yield* registerServiceLive.handler(network).pipe(asWorker("network"));
      // A key service joining the web suite.
      const joined = yield* Effect.exit(
        registerServiceLive.handler(keyedChat).pipe(asWorker("network"))
      );
      return { joined, replaced };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  for (const refused of [exit.value.replaced, exit.value.joined]) {
    const reason = failure(refused);
    assert.equal(reason._tag, "ServiceRejected");
    assert.match(reason.message, /a suite is one or the other/u);
  }
});

test("a web account keeps its name, and only the site's own worker adds a service to its suite", async () => {
  const { close, run } = open(makeWorld());
  const feed: Service = {
    ...network,
    id: "network-feed",
    name: "Network feed",
    suite: { id: "network", name: "Network" },
  };
  const exit = await run(
    Effect.gen(function* fixed() {
      yield* registerServiceLive.handler(network).pipe(asWorker("network"));
      yield* keep("work");
      yield* applyWebState(state("work", "connected"));
      const renamed = yield* Effect.exit(
        renameAccountLive.handler({
          account: "work",
          service: "network",
          to: "job",
        })
      );
      const elsewhere = yield* Effect.exit(
        registerServiceLive.handler({
          ...network,
          id: "copycat",
          name: "Copycat",
        })
      );
      const stranger = yield* Effect.exit(
        registerServiceLive.handler(feed).pipe(asWorker("stranger"))
      );
      const squatter = yield* Effect.exit(
        registerServiceLive
          .handler({ ...network, name: "Not the network" })
          .pipe(asWorker("stranger"))
      );
      const own = yield* registerServiceLive
        .handler(feed)
        .pipe(asWorker("network"));
      return { elsewhere, own, renamed, squatter, stranger };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  // Shown as job from now on; its session, and what calls it, keep work.
  assert.ok(Exit.isSuccess(exit.value.renamed));
  assert.equal(exit.value.renamed.value.account, "work");
  assert.match(
    failure(exit.value.elsewhere).message,
    /a service of a site has the site's name as its id, or as its suite/u
  );
  for (const refused of [exit.value.stranger, exit.value.squatter]) {
    assert.match(
      failure(refused).message,
      /only the site's own worker \(or the one CONNECT_SERVICE_OWNERS names for it\) registers its services/u
    );
  }
  assert.equal(exit.value.own.service, "network-feed");
});

test("the session is connect's secret, which only the keeper is told of and may read", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* custody() {
      yield* services.set(network.id, network);
      yield* keep("work");
      const kept = yield* sessionOf("work");
      yield* applyWebState(state("work", "connected"));
      const created = world.secrets.get("connect.web.network.work");
      const readers = world.readersOf.get("connect.web.network.work");
      // web-sessions writes its session; asking again leaves it as it is.
      world.secrets.set("connect.web.network.work", '{"cookies":[]}');
      const again = yield* sessionOf("work");
      const keptValue = world.secrets.get("connect.web.network.work");
      const stranger = yield* Effect.exit(
        webSessionLive
          .handler({ account: "work", site: "network" })
          .pipe(asWorker("other-worker"))
      );
      const nobody = yield* Effect.exit(
        webSessionLive.handler({ account: "work", site: "network" })
      );
      // An account nobody asked connect for: no session, and no account made.
      const unknown = yield* Effect.exit(sessionOf("home"));
      yield* keep("home");
      const home = yield* sessionOf("home");
      const waiting = yield* listAccountsLive.handler({});
      const announcedWhileWaiting = world.events.some(
        (event) => event.account === "home"
      );
      // web-sessions' own sentence is another worker's text: the person reads connect's words for
      // why, and never that sentence.
      yield* applyWebState(
        state("home", "needs_person", {
          fix: "Open the site and confirm the code it sent you.",
          why: "second_factor",
        })
      );
      const fixed = yield* listAccountsLive.handler({});
      const site = yield* Effect.exit(
        webSessionLive
          .handler({ account: "work", site: "elsewhere" })
          .pipe(asWorker("web-sessions"))
      );
      yield* removeAccountLive
        .handler({ account: "work", service: "network" })
        .pipe(Effect.provide(keeperAs("web-sessions", {})));
      return {
        again,
        announcedWhileWaiting,
        created,
        fixed,
        home,
        kept,
        keptValue,
        readers,
        nobody,
        site,
        stranger,
        unknown,
        waiting,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const {
    again,
    created,
    fixed,
    home,
    kept,
    keptValue,
    nobody,
    site,
    stranger,
    unknown,
    waiting,
  } = exit.value;
  assert.equal(failure(unknown)._tag, "AccountNotFound");
  assert.equal(created, "{}");
  // A sign-in under way is not announced as needing anyone.
  assert.equal(exit.value.announcedWhileWaiting, false);
  assert.deepEqual(
    world.events
      .filter((event) => event.account === "home")
      .map((event) => event.reason),
    [reasonOf("second_factor").text]
  );
  assert.equal(home.secret, "secret://connect.web.network.home");
  const homeWaiting = waiting.accounts.find((each) => each.account === "home");
  assert.equal(homeWaiting?.status, "needs_sign_in");
  assert.equal(homeWaiting?.reason, reasonOf("never_signed_in").text);
  // An account already connected stays so when its session is asked for.
  assert.equal(
    waiting.accounts.find((each) => each.account === "work")?.status,
    "connected"
  );
  assert.equal(
    fixed.accounts.find((each) => each.account === "home")?.reason,
    reasonOf("second_factor").text
  );
  assert.deepEqual(kept, {
    consumers: ["connect", "web-sessions"],
    secret: "secret://connect.web.network.work",
  });
  assert.deepEqual(again, kept);
  assert.equal(keptValue, '{"cookies":[]}');
  assert.deepEqual(exit.value.readers, ["web-sessions"]);
  assert.equal(failure(stranger)._tag, "NotAKeeper");
  assert.equal(failure(nobody)._tag, "NotAKeeper");
  assert.equal(failure(site)._tag, "UnknownService");
  // Removing the account deleted it.
  assert.equal(world.secrets.has("connect.web.network.work"), false);
});

test("an event only makes connect read web-sessions' list again: as connect's own observer, from the keeper's list", async () => {
  const { close, run } = open(makeWorld());
  const read = { count: 0 };
  const truth = [state("work", "connected")];
  // What a forged event would claim: only its site is even read.
  const event = { input: { site: "network" } };
  const exit = await run(
    Effect.gen(function* believed() {
      yield* services.set(network.id, network);
      yield* keep("work");
      // Called directly, by a worker that says it is web-sessions: no activation, nothing read.
      yield* webAccountChangedLive
        .handler(event)
        .pipe(asInvocation("web-sessions"));
      yield* webAccountChangedLive
        .handler(event)
        .pipe(asInvocation("iii-engine", "someone-elses-observer"));
      const forged = yield* listAccountsLive.handler({});
      const readAfterForged = read.count;
      // An activation of connect's own observer: web-sessions' list is read and believed.
      yield* webAccountChangedLive
        .handler(event)
        .pipe(asInvocation("iii-engine", WEB_OBSERVER_ID));
      const real = yield* listAccountsLive.handler({});
      return { forged, readAfterForged, real };
    }).pipe(
      Effect.provide(keeperAs("web-sessions", { accounts: () => truth, read }))
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.forged.accounts[0]?.status, "needs_sign_in");
  assert.equal(exit.value.readAfterForged, 0);
  assert.equal(exit.value.real.accounts[0]?.status, "connected");
  assert.equal(read.count, 1);
});

test("a list served by any worker but the keeper is not read; the scheduled check reads the keeper's", async () => {
  const read = { count: 0 };
  const truth = [state("work", "connected")];
  const impostor = open(makeWorld());
  const ignored = await impostor.run(
    Effect.gen(function* impostorList() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* checkAccountsLive.handler({});
      return yield* listAccountsLive.handler({});
    }).pipe(
      Effect.provide(keeperAs("stranger", { accounts: () => truth, read }))
    )
  );
  await impostor.close();
  const keeper = open(makeWorld());
  const checked = await keeper.run(
    Effect.gen(function* keeperList() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* checkAccountsLive.handler({});
      return yield* listAccountsLive.handler({});
    }).pipe(
      Effect.provide(keeperAs("web-sessions", { accounts: () => truth, read }))
    )
  );
  await keeper.close();
  assert.ok(Exit.isSuccess(ignored));
  assert.equal(ignored.value.accounts[0]?.status, "needs_sign_in");
  assert.ok(Exit.isSuccess(checked));
  assert.equal(checked.value.accounts[0]?.status, "connected");
  assert.equal(read.count, 1);
});

test("a site's service is the site, or in its suite", () => {
  assert.equal(whyNot(network), undefined);
  assert.equal(
    whyNot({
      ...network,
      id: "network-feed",
      suite: { id: "network", name: "Network" },
    }),
    undefined
  );
  assert.match(
    whyNot({ ...network, id: "squatter" }) ?? "",
    /a service of a site has the site's name as its id, or as its suite/u
  );
});

test("of two reads at once, only the write that connected the account announces it; an older state never passes for the newest", async () => {
  // A busy engine, in the order that once announced twice: both reads take their snapshot of the
  // account, then one writes, and only then does the other read the account again to change it.
  const firstWrite = Effect.runSync(Deferred.make<true>());
  let accountReads = 0;
  let racing = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.gen(function* ordered() {
      yield* Effect.yieldNow;
      const onAccounts = inScope("connect.accounts")(payload);
      if (racing && onAccounts && functionId === stateGet.id) {
        accountReads += 1;
        if (accountReads === 4) {
          yield* Deferred.await(firstWrite);
        }
      }
      const answer = yield* proceed;
      if (racing && onAccounts && functionId === stateSwap.id) {
        yield* Deferred.succeed(firstWrite, true);
      }
      return answer;
    })
  );
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* raced() {
      yield* services.set(network.id, network);
      yield* keep("work");
      racing = true;
      yield* Effect.all(
        [
          applyWebState(state("work", "connected")),
          applyWebState(state("work", "connected")),
        ],
        { concurrency: "unbounded" }
      );
      racing = false;
      const announced = world.events.filter(
        (event) => event.status === "connected"
      ).length;
      // Needing a person in January, still in March (nothing new but the time), then a state of
      // February: older than March, so it is left.
      yield* keep("home");
      yield* applyWebState(
        state("home", "needs_person", {
          checked_at: "2026-01-01T00:00:00.000Z",
          why: "signed_out",
        })
      );
      yield* applyWebState(
        state("home", "needs_person", {
          checked_at: "2026-03-01T00:00:00.000Z",
          why: "signed_out",
        })
      );
      yield* applyWebState(
        state("home", "connected", { checked_at: "2026-02-01T00:00:00.000Z" })
      );
      const accounts = yield* listAccountsLive.handler({});
      return { accounts, announced };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.announced, 1);
  assert.equal(
    exit.value.accounts.accounts.find((each) => each.account === "home")
      ?.status,
    "needs_sign_in"
  );
});

test("of two writes from the same read, one lands; the other reads again, and only the first connects the account", async () => {
  // A busy engine: every call lets the other run first, so both read before either writes.
  const swaps: boolean[] = [];
  let racing = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.gen(function* interleaved() {
      yield* Effect.yieldNow;
      const answer = yield* proceed;
      const onAccounts = inScope("connect.accounts")(payload);
      if (racing && onAccounts && functionId === stateSwap.id) {
        swaps.push(Option.exists(swapped(answer), (each) => each.swapped));
      }
      return answer;
    })
  );
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* raced() {
      yield* services.set(network.id, network);
      yield* keep("work");
      racing = true;
      yield* Effect.all(
        [
          applyWebState(state("work", "connected")),
          applyWebState(state("work", "connected")),
        ],
        { concurrency: "unbounded" }
      );
      racing = false;
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(
    swaps.toSorted((a, b) => Number(a) - Number(b)),
    [false, true, true]
  );
  assert.equal(
    world.events.filter((event) => event.status === "connected").length,
    1
  );
});

test("a connected account web-sessions no longer lists needs a sign-in again", async () => {
  const read = { count: 0 };
  let truth: readonly WebState[] = [state("work", "connected")];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* forgottenThere() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* keep("home");
      yield* checkAccountsLive.handler({});
      const listed = yield* listAccountsLive.handler({});
      truth = [];
      yield* checkAccountsLive.handler({});
      const gone = yield* listAccountsLive.handler({});
      return { gone, listed };
    }).pipe(
      Effect.provide(keeperAs("web-sessions", { accounts: () => truth, read }))
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const statusOf = (accounts: typeof exit.value.gone.accounts, name: string) =>
    accounts.find((each) => each.account === name)?.status;
  assert.equal(statusOf(exit.value.listed.accounts, "work"), "connected");
  assert.equal(statusOf(exit.value.gone.accounts, "work"), "needs_sign_in");
  assert.equal(
    exit.value.gone.accounts.find((each) => each.account === "work")?.reason,
    reasonOf("signed_out").text
  );
  // One that never signed in stays as it was.
  assert.equal(statusOf(exit.value.gone.accounts, "home"), "needs_sign_in");
});

test("a session asked for while its account is removed goes with it, whichever runs first", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const name = "connect.web.network.work";
  const exit = await run(
    Effect.gen(function* removedMeanwhile() {
      yield* services.set(network.id, network);
      yield* keepWaiting("work");
      // The removal ends between the request's check of the account and its write.
      world.afterWrite = (written) => {
        world.afterWrite = undefined;
        if (written === name) {
          world.lose("connect.accounts");
        }
      };
      return yield* Effect.exit(sessionOf("work"));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(failure(exit.value)._tag, "AccountNotFound");
  assert.equal(world.secrets.has(name), false);
});

test("a first start leaves an unreadable account and its saved session alone", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const name = "connect.web.network.work";
  const row = { account: "work", service: "network", status: "future" };
  world.secrets.set(name, "saved");
  const exit = await run(
    Effect.gen(function* unreadable() {
      yield* services.set(network.id, network);
      yield* callWorker(stateSet, {
        key: "network:work",
        scope: "connect.accounts",
        value: row,
      });
      const refused = failure(
        yield* Effect.exit(
          webSignInLive
            .handler({ account: "work", service: network.id })
            .pipe(Effect.provide(keeperAs("web-sessions", {})))
        )
      );
      assert.equal(refused._tag, "SignInFailed");
      assert.equal(refused.said?.id, "web-sign-in.not-kept");
      assert.deepEqual(refused.said?.args.why, {
        id: "web-session-custody.unreadable",
        args: {},
      });
      return yield* keepWaiting("work");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.created, false);
  assert.ok(Option.isNone(exit.value.kept));
  assert.deepEqual(world.records("connect.accounts"), [row]);
  assert.equal(world.secrets.get(name), "saved");
  assert.match(exit.value.why.text, /could not read/u);
});

test("an account made again gets no old session, and a reader another worker added is taken off", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const name = "connect.web.network.home";
  const exit = await run(
    Effect.gen(function* fresh() {
      yield* services.set(network.id, network);
      // A session left under the name (its account removed while the store was away).
      world.secrets.set(name, '{"cookies":["old"]}');
      world.readersOf.set(name, ["web-sessions"]);
      yield* keepWaiting("home");
      const leftover = world.secrets.has(name);
      // Another worker made itself a reader meanwhile: asking for the session takes it off.
      world.secrets.set(name, "{}");
      world.readersOf.set(name, ["web-sessions", "stranger"]);
      const planted = yield* Effect.exit(sessionOf("home"));
      const readers = world.readersOf.get(name);
      // The store away while a new account is asked for: nothing is kept.
      world.storeDown = true;
      const away = yield* keepWaiting("spare");
      world.storeDown = false;
      const listed = yield* listAccountsLive.handler({});
      return { away, leftover, listed, planted, readers };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.leftover, false);
  assert.ok(Exit.isSuccess(exit.value.planted));
  assert.deepEqual(exit.value.readers, ["web-sessions"]);
  assert.ok(Option.isNone(exit.value.away.kept));
  assert.match(exit.value.away.why.text, /could not be deleted/u);
  assert.deepEqual(
    exit.value.listed.accounts.map(({ account }) => account),
    ["home"]
  );
});

test("every check gives each web session exactly connect and the keepers named now as readers", async () => {
  // The list changed: old-keeper was a keeper when these sessions were made, new-keeper is now.
  const world = makeWorld({ web_keepers: ["web-sessions", "new-keeper"] });
  const { close, run } = open(world);
  const sessions = {
    "connect.web.network.fine": ["new-keeper", "web-sessions"],
    "connect.web.network.home": ["web-sessions", "stranger"],
    "connect.web.network.work": ["old-keeper"],
  };
  for (const [name, readers] of Object.entries(sessions)) {
    world.secrets.set(name, "{}");
    world.readersOf.set(name, readers);
  }
  // Sign-ins' readers are not web sessions': left alone, even a suite named web's.
  for (const name of ["connect.network.main", "connect.web.main"]) {
    world.secrets.set(name, "{}");
    world.readersOf.set(name, ["todo-worker"]);
  }
  // A session whose account is gone gets no new reader.
  world.secrets.set("connect.web.network.gone", "{}");
  world.readersOf.set("connect.web.network.gone", ["old-keeper"]);
  const exit = await run(
    Effect.gen(function* check() {
      yield* services.set(network.id, network);
      for (const account of ["fine", "home", "work"]) {
        yield* keepWaiting(account);
      }
      // keepWaiting clears what was under each name: the sessions are put back as they were.
      // The store fails on one more, listed first: the others are set all the same.
      yield* keepWaiting("down");
      world.secrets.set("connect.web.network.down", "{}");
      world.readersOf.set("connect.web.network.down", ["old-keeper"]);
      world.refuseReaders.add("connect.web.network.down");
      for (const [name, readers] of Object.entries(sessions)) {
        world.secrets.set(name, "{}");
        world.readersOf.set(name, readers);
      }
      return yield* checkAccountsLive.handler({});
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  for (const name of ["connect.web.network.gone", "connect.web.network.down"]) {
    assert.deepEqual(world.readersOf.get(name), ["old-keeper"], name);
  }
  for (const name of Object.keys(sessions)) {
    assert.deepEqual(
      [...(world.readersOf.get(name) ?? [])].toSorted((a, b) =>
        a.localeCompare(b)
      ),
      ["new-keeper", "web-sessions"],
      name
    );
  }
  for (const name of ["connect.network.main", "connect.web.main"]) {
    assert.deepEqual(world.readersOf.get(name), ["todo-worker"], name);
  }
});

test("web-sessions stays a reader of every website sign-in while connect takes a key over, replaces it and removes it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const names = ["home", "work", "spare"].map(
    (account) => `connect.web.network.${account}`
  );
  const kept = () =>
    names.map((name) => ({
      name,
      readers: world.readersOf.get(name),
      value: world.secrets.get(name),
    }));
  const signedIn = names.map((name) => ({
    name,
    readers: ["web-sessions"],
    value: `{"cookies":["${name}"]}`,
  }));
  const LICENCE = "STEALTH_LICENCE_KEY";
  const declared: Declarations = {
    entries: judge(
      [
        {
          description: {
            api: { base_url: "https://api.stealth.example.com" },
            auth: { in: "header", name: "authorization", type: "api_key" },
            id: "stealth",
            name: "Stealth",
          },
          owner: "stealth",
          store_as: { readers: ["stealth"], secret: LICENCE },
          takes_kept: true,
          value: { prefix: "st_" },
        },
      ],
      true
    ),
    file: "read",
    loopback: false,
    outcomes: new Map(),
    suiteRefused: new Map(),
    workerRefused: new Set(),
  };
  const exit = await run(
    Effect.gen(function* beside() {
      yield* services.set(network.id, network);
      for (const account of ["home", "work", "spare"]) {
        yield* keepWaiting(account);
        yield* sessionOf(account);
      }
      for (const { name, value } of signedIn) {
        world.secrets.set(name, value);
      }
      assert.deepEqual(kept(), signedIn, "as web-sessions left them");

      // A key somebody kept, for another worker: taken over, replaced and removed.
      world.secrets.set(LICENCE, "st_kept-1");
      world.readersOf.set(LICENCE, ["a-script"]);
      yield* registerDeclared;
      yield* checkAccountsLive.handler({});
      assert.deepEqual(world.readersOf.get(LICENCE), ["stealth"]);
      assert.deepEqual(kept(), signedIn, "after the take-over");
      const [taken] = yield* accountsOf("stealth");
      const named = { account: taken?.account ?? "", service: "stealth" };
      yield* linkNewKeyLive.handler({ ...named, key: "st_second-2" });
      assert.equal(world.secrets.get(LICENCE), "st_second-2");
      assert.deepEqual(kept(), signedIn, "after the key was replaced");
      yield* removeAccountLive.handler(named);
      yield* checkAccountsLive.handler({ force: true });
      assert.deepEqual(kept(), signedIn, "after it was removed");

      // web-sessions asks for each again, as it does before it writes a renewed session.
      for (const account of ["home", "work", "spare"]) {
        const session = yield* sessionOf(account);
        assert.deepEqual(session.consumers, ["connect", "web-sessions"]);
      }
      assert.deepEqual(kept(), signedIn, "after it asked again");
    }).pipe(Effect.provideService(Declared, declared))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a web session's name has a site and an account after its prefix; a suite named web's sign-in is none", () => {
  assert.deepEqual(webSessionOf("connect.web.network.work"), {
    account: "work",
    site: "network",
  });
  for (const name of [
    "connect.web.main",
    "connect.web.network.work.more",
    "connect.web..work",
    "connect.web.network.",
    "connect.network.work",
  ]) {
    assert.equal(webSessionOf(name), undefined, name);
  }
});

test("a state cannot connect an account before a keeper was told where its session is", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* earlyState() {
      yield* services.set(network.id, network);
      // As a state read before an account was removed, arriving after it was asked for again.
      yield* keepWaiting("work");
      yield* applyWebState(state("work", "connected"));
      const early = yield* listAccountsLive.handler({});
      yield* sessionOf("work");
      yield* applyWebState(state("work", "connected"));
      const placed = yield* listAccountsLive.handler({});
      return { early, placed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.early.accounts[0]?.status, "needs_sign_in");
  assert.equal(exit.value.placed.accounts[0]?.status, "connected");
});

test("a burst of events reads a site's list twice, not once each", async () => {
  const read = { count: 0 };
  const firstRead = Effect.runSync(Deferred.make<true>());
  const { close, run } = open(makeWorld());
  const hint = webAccountChangedLive
    .handler({ input: { site: "network" } })
    .pipe(asInvocation("iii-engine", WEB_OBSERVER_ID));
  const exit = await run(
    Effect.gen(function* burst() {
      yield* services.set(network.id, network);
      const fibers = yield* Effect.forEach([1, 2, 3, 4, 5], () =>
        Effect.forkChild(hint)
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(firstRead, true);
      yield* Effect.all(fibers.map((fiber) => Fiber.join(fiber)));
    }).pipe(Effect.provide(keeperAs("web-sessions", { firstRead, read })))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(read.count, 2);
});

test("the page explains what to do at a checkpoint, consent screen or unexpected redirect", () => {
  assert.match(reasonOf("confirm_identity").text, /security check/u);
  assert.match(
    reasonOf("consent").text,
    /agree to something.*Sign in again and answer it there/u
  );
  assert.match(reasonOf("unexpected_redirect").text, /another page/u);
  assert.match(reasonOf("signed_out").text, /signed you out.*Sign in again/u);
});

for (const failed of [true, false]) {
  test(`a web sign-in reports ${failed ? "a failure in connect's words" : "success"} to its link`, async () => {
    const { run, close } = open(makeWorld());
    const result = await run(
      Effect.gen(function* webStatus() {
        yield* services.set(network.id, network);
        const { attempt } = yield* posted({
          account: "work",
          service: network.id,
        }).pipe(Effect.provide(keeperAs("web-sessions", {})));
        yield* applyWebState(state("work", "signing_in"));
        yield* expectWaiting(attempt, network.id);
        if (failed) {
          yield* applyWebState(
            state("work", "needs_person", {
              fix: "private",
              why: "sign_in_failed",
            })
          );
        } else {
          yield* sessionOf("work");
          yield* applyWebState(state("work", "connected"));
        }
        const answer = yield* expectEnded(
          attempt,
          network.id,
          failed
            ? { key: "web-accounts.reason.sign-in-failed" }
            : { account: "work" }
        );
        assert.ok(!JSON.stringify(answer).includes("private"));
      })
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

test("a new web account under the same name cannot complete an older sign-in", async () => {
  const { run, close } = open(makeWorld());
  const result = await run(
    Effect.gen(function* anotherAccount() {
      yield* services.set(network.id, network);
      const { attempt } = yield* posted({
        account: "work",
        service: network.id,
      });
      yield* removeAccountLive.handler({
        account: "work",
        service: network.id,
      });
      yield* keep("work");
      yield* applyWebState(state("work", "connected"));
      yield* expectWaiting(attempt, network.id);
    }).pipe(Effect.provide(keeperAs("web-sessions", {})))
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
});

for (const keeperKind of ["current", "older", "stale"]) {
  test(`the ${keeperKind} keeper reports a result before the sign-in call returns`, async () => {
    const { run, close } = open(makeWorld());
    const opening = Effect.runSync(Deferred.make<true>());
    const answer = Effect.runSync(Deferred.make<true>());
    const read = { count: 0 };
    const keeper = keeperAs("web-sessions", {
      read,
      beforeAnswer: Deferred.succeed(opening, true).pipe(
        Effect.andThen(Deferred.await(answer)),
        Effect.asVoid
      ),
      opened: () =>
        keeperKind === "current"
          ? { tab: "t1", sign_in_id: "early" }
          : { tab: "t1" },
      accounts: () => {
        if (keeperKind === "stale" && read.count > 1) {
          return [state("work", "signing_in")];
        }
        if (keeperKind !== "current") {
          return [state("work", "needs_person", { why: "sign_in_failed" })];
        }
        return [
          state("work", "needs_person", {
            sign_ins: [
              { id: "early", state: "needs_person", why: "sign_in_failed" },
              { id: "other", state: "needs_person", why: "consent" },
            ],
            why: "consent",
          }),
        ];
      },
    });
    const result = await run(
      Effect.gen(function* early() {
        yield* services.set(network.id, network);
        const start = yield* Effect.forkChild(
          posted({ account: "work", service: network.id })
        );
        yield* Deferred.await(opening);
        yield* reconcileWebAccounts(network.id);
        yield* Deferred.succeed(answer, true);
        const { attempt } = yield* Fiber.join(start);
        assert.equal(read.count, keeperKind === "current" ? 1 : 2);
        if (keeperKind === "stale") {
          yield* expectWaiting(attempt, network.id);
          return;
        }
        yield* expectEnded(attempt, network.id, {
          key: "web-accounts.reason.sign-in-failed",
        });
      }).pipe(Effect.provide(keeper))
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

test("two web tabs for one account finish independently, even out of order", async () => {
  const { run, close } = open(makeWorld());
  let tab = 0;
  let listed: WebState[] = [];
  const keeper = keeperAs("web-sessions", {
    accounts: () => listed,
    opened: () => {
      tab += 1;
      return { sign_in_id: `try-${tab}`, tab: `tab-${tab}` };
    },
  });
  const result = await run(
    Effect.gen(function* twoTabs() {
      yield* services.set(network.id, network);
      const input = { account: "work", service: network.id };
      const first = yield* posted(input);
      const second = yield* webSignInLive.handler(input);
      assert.notEqual(first.attempt, second.attempt);
      assert.equal(second.tab, "tab-2");
      const refusal = {
        id: "try-2",
        state: "needs_person" as const,
        why: "sign_in_failed",
      };
      listed = [
        state("work", "needs_person", {
          sign_ins: [refusal],
          why: refusal.why,
        }),
      ];
      yield* reconcileWebAccounts(network.id);
      yield* expectWaiting(first.attempt, network.id);
      const failed = yield* accountAttemptLive.handler({
        attempt: second.attempt,
      });
      assert.equal(failed.state, "failed");
      assert.equal(failed.reason.key, "web-accounts.reason.sign-in-failed");
      yield* sessionOf("work");
      listed = [
        state("work", "connected", {
          sign_ins: [refusal, { id: "try-1", state: "connected" }],
        }),
      ];
      yield* reconcileWebAccounts(network.id);
      assert.deepEqual(
        yield* accountAttemptLive.handler({ attempt: second.attempt }),
        failed
      );
      yield* expectEnded(first.attempt, network.id, { account: "work" });
    }).pipe(Effect.provide(keeper))
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
});

for (const [stands, reason] of [
  ["connected", "web-accounts.reason.not-confirmed-connected"],
  ["needs_person", "web-accounts.reason.not-confirmed"],
] as const) {
  test(`a sign-in that is not confirmed on an account that is ${stands} says which`, async () => {
    const { run, close } = open(makeWorld());
    let listed: WebState[] = [];
    const keeper = keeperAs("web-sessions", {
      accounts: () => listed,
      opened: () => ({ sign_in_id: "try-1", tab: "tab-1" }),
    });
    const result = await run(
      Effect.gen(function* unsure() {
        yield* services.set(network.id, network);
        const opened = yield* webSignInLive.handler({
          account: "work",
          service: network.id,
        });
        const why = "not_confirmed";
        const ended = {
          sign_ins: [{ id: "try-1", state: "needs_person" as const, why }],
        };
        listed = [
          state(
            "work",
            stands,
            stands === "connected" ? ended : { ...ended, why }
          ),
        ];
        yield* reconcileWebAccounts(network.id);
        yield* expectEnded(opened.attempt, network.id, { key: reason });
      }).pipe(Effect.provide(keeper))
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

for (const readFirst of [true, false]) {
  test(`a web timeout stays readable when ${readFirst ? "read" : "reconciled"} at the deadline`, async () => {
    const { run, close } = open(makeWorld());
    const keeper = keeperAs("web-sessions", {
      opened: () => ({ tab: "t1", expires_at: new Date(60_000).toISOString() }),
    });
    const result = await run(
      Effect.gen(function* deadline() {
        yield* services.set(network.id, network);
        const { attempt } = yield* posted({
          account: "work",
          service: network.id,
        });
        yield* TestClock.setTime(59_999);
        yield* expectWaiting(attempt, network.id);
        yield* TestClock.adjust(1);
        if (readFirst) {
          assert.equal(
            (yield* accountAttemptLive.handler({ attempt })).state,
            "failed"
          );
        }
        yield* applyWebState(
          state("work", "needs_person", { why: "sign_in_failed" })
        );
        yield* expectEnded(attempt, network.id, { key: "sign-in.expired" });
      }).pipe(Effect.provide(Layer.merge(keeper, TestClock.layer())))
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

test("an older keeper's account state cannot decide between overlapping tabs", async () => {
  const { run, close } = open(makeWorld());
  let tab = 0;
  const keeper = keeperAs("web-sessions", {
    opened: () => {
      tab += 1;
      return {
        tab: `tab-${tab}`,
        expires_at: new Date(tab * 60_000).toISOString(),
      };
    },
  });
  const result = await run(
    Effect.gen(function* noId() {
      yield* services.set(network.id, network);
      const input = { account: "work", service: network.id };
      const first = yield* webSignInLive.handler(input);
      const second = yield* webSignInLive.handler(input);
      const refusal = state("work", "needs_person", { why: "sign_in_failed" });
      yield* applyWebState(refusal);
      yield* expectWaiting(first.attempt, network.id);
      yield* expectWaiting(second.attempt, network.id);
      yield* TestClock.adjust("1 minute");
      yield* applyWebState(refusal);
      yield* expectWaiting(second.attempt, network.id);
      yield* expectEnded(first.attempt, network.id, { key: "sign-in.expired" });
    }).pipe(Effect.provide(Layer.merge(keeper, TestClock.layer())))
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a refused sign-in check shows only the status and clears on connection", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* checkRefused() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* applyWebState(
        state("work", "needs_person", {
          why: "check_refused",
          check_status: 429,
          fix: "private site message",
        })
      );
      const refused = yield* listAccountsLive.handler({});
      yield* applyWebState(state("work", "connected"));
      return { refused, connected: yield* listAccountsLive.handler({}) };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const [row] = exit.value.refused.accounts;
  assert.equal(row?.status, "needs_sign_in");
  assert.ok(row.services !== undefined);
  assert.match(row.reason ?? "", /429.*later/u);
  assert.doesNotMatch(JSON.stringify(row), /private site message/u);
  assert.equal(exit.value.connected.accounts[0]?.status, "connected");
  assert.equal(exit.value.connected.accounts[0]?.reason, undefined);
});

test("a security check is said as one to finish, and as the end only where it keeps coming back", () => {
  assert.match(
    reasonOf("captcha").text,
    /security check\. Sign in again and finish it there\. If it keeps coming back, .*doesn't work/u
  );
});

test("an unfinished handoff and a server problem give different next steps", () => {
  assert.match(reasonOf("sign_in_incomplete").text, /closed.*Sign in again/u);
  assert.equal(
    reasonOf("sign_in_interrupted").text,
    "The sign-in was interrupted. Start it again."
  );
  assert.match(
    reasonOf("sign_in_unavailable").text,
    /checked or saved.*try again/iu
  );
});

for (const [why, words] of [
  ["sign_in_incomplete", /closed.*Sign in again/u],
  ["sign_in_interrupted", /The sign-in was interrupted\. Start it again\./u],
  // The page leaves the status out: it is for agents.
  [
    "check_refused",
    /refused the check of this sign-in\. Try signing in again later/u,
  ],
] as const) {
  test(`the open page replaces Continue with the first sign-in's ${why} reason`, async ({
    onTestFinished,
  }) => {
    const world = makeWorld();
    const { close, run } = open(world);
    onTestFinished(close);
    assert.ok(Exit.isSuccess(await run(services.set(network.id, network))));
    const entry = {
      accounts: ["home"],
      id: network.id,
      name: network.name,
      sign_in_url: "https://connect.example.com",
      suite: network.id,
      suite_name: network.name,
      takes: "web" as const,
    };
    const console = fakeConsole(async (id, input) => {
      switch (id) {
        case "connect::accounts::list": {
          const result = await run(listAccountsLive.handler({}));
          assert.ok(Exit.isSuccess(result));
          return result.value;
        }
        case "connect::clients::list": {
          return { clients: [] };
        }
        case "connect::services::list": {
          return { services: [entry] };
        }
        case "connect::accounts::web-sign-in": {
          const started = await run(
            webSignInLive
              .handler(Schema.decodeUnknownSync(webSignInFn.input)(input))
              .pipe(Effect.provide(keeperAs("web-sessions", {})))
          );
          assert.ok(Exit.isSuccess(started));
          return started.value;
        }
        default: {
          throw new Error(id);
        }
      }
    });
    const registry = console.registry();
    onTestFinished(() => {
      registry.dispose();
    });
    registry.mount(waitState);
    registry.mount(snapshot);
    const read = async () =>
      await Effect.runPromise(
        AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
      );
    const [suite] = suitesOf([entry], []);
    assert.ok(suite);
    registry.set(startSignIn, {
      action: {
        kind: "sign-in",
        input: { service: network.id, account: "home" },
      },
      suite,
      panels: { open: () => {} },
    });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
    );
    const waiting = await read();
    assert.equal(waiting.accounts[0]?.reason, reasonOf("never_signed_in").text);
    assert.equal(
      registry.get(waitState).waiting[0]?.inBrowser?.service,
      network.id
    );
    assert.equal(world.events.length, 0);
    const terminal = state("home", "needs_person", {
      checked_at: "2026-03-01T09:00:00Z",
      ...(why === "check_refused" ? { why, check_status: 429 } : { why }),
    });
    const hint = webAccountChangedLive
      .handler({ input: { site: network.id } })
      .pipe(
        asInvocation("iii-engine", WEB_OBSERVER_ID),
        Effect.provide(keeperAs("web-sessions", { accounts: () => [terminal] }))
      );
    assert.ok(Exit.isSuccess(await run(hint)));
    assert.ok(Exit.isSuccess(await run(hint)));
    assert.equal(world.events.length, 1);
    await console.fire("connect::accounts::on-changed", world.events[0]);
    assert.deepEqual(registry.get(waitState).waiting, []);
    const current = await read();
    const [site] = suitesOf(current.services, current.accounts);
    const [kept] = site?.accounts ?? [];
    assert.ok(site && kept);
    assert.match(noteOf(site, kept) ?? "", words);
  });
}

const reportReason = (day: number, why = "captcha") =>
  applyWebState(
    state("home", "needs_person", {
      why,
      checked_at: `2026-03-0${day}T09:00:00Z`,
    })
  );

test("the same reason advances the check time quietly until a sign-in finishes", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* reports() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* reportReason(1);
      yield* reportReason(3);
      yield* reportReason(2, "signed_out");
      const quiet = world.events.length;
      yield* reportReason(4, "second_factor");
      yield* applyWebState(state("home", "signing_in"));
      yield* reportReason(5, "second_factor");
      yield* reportReason(6, "second_factor");
      return quiet;
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value, 1);
  assert.deepEqual(
    world.events.map((event) => event.reason),
    [
      reasonOf("captcha").text,
      reasonOf("second_factor").text,
      reasonOf("second_factor").text,
    ]
  );
  // Signed out once, for whoever acts on that, however often why is told.
  assert.equal(new Set(world.events.map((event) => event.event_id)).size, 1);
  assert.notEqual(world.events[0]?.event_id, undefined);
});

const connectedOn = (day: number) =>
  applyWebState(
    state("home", "connected", { checked_at: `2026-03-0${day}T09:00:00Z` })
  );

test("an answer read before a sign-in started cannot finish it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* reconnect() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* connectedOn(1);
      const first = world.events.length;
      yield* applyWebState(
        state("home", "signing_in", { checked_at: "2026-03-01T09:00:00Z" })
      );
      // The scheduled read made just before Reconnect lands after the wait began.
      yield* connectedOn(1);
      const stale = world.events.length;
      yield* connectedOn(2);
      return { first, stale, finished: world.events.length };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, { first: 1, stale: 1, finished: 2 });
});

test("a sign-in started from the page finishes on the same reason without a list read seeing it wait", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* retry() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* reportReason(1);
      const first = world.events.length;
      yield* page("home", POSTED).pipe(
        Effect.provide(keeperAs("web-sessions", {}))
      );
      yield* reportReason(1);
      const stale = world.events.length;
      yield* reportReason(2);
      return { first, stale, finished: world.events.length };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, { first: 1, stale: 1, finished: 2 });
});

test("a start's own answer cannot lower the time a list read saw it begin at", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* reconnect() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* connectedOn(1);
      // web-sessions checked again on day 2; connect has not read it yet.
      yield* applyWebState(
        state("home", "signing_in", { checked_at: "2026-03-02T09:00:00Z" })
      );
      yield* page("home", POSTED).pipe(
        Effect.provide(keeperAs("web-sessions", {}))
      );
      const first = world.events.length;
      yield* connectedOn(2);
      const pending = yield* listAccountsLive.handler({});
      assert.equal(pending.accounts[0]?.status, "connected");
      const stale = world.events.length;
      yield* connectedOn(3);
      return { first, stale, finished: world.events.length };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { first: 1, stale: 1, finished: 2 });
});

test("while a sign-in waits, an older answer with another reason stays quiet", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* olderAnswer() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* reportReason(1);
      const first = world.events.length;
      yield* applyWebState(
        state("home", "signing_in", { checked_at: "2026-03-02T09:00:00Z" })
      );
      yield* reportReason(2, "second_factor");
      const stale = world.events.length;
      yield* reportReason(3, "second_factor");
      return { first, stale, finished: world.events.length };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, { first: 1, stale: 1, finished: 2 });
});

test("an account web-sessions forgot while a sign-in waited ends the wait and says so", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* forgotten() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* connectedOn(1);
      yield* applyWebState(
        state("home", "signing_in", { checked_at: "2026-03-01T09:00:00Z" })
      );
      yield* webSignInLive
        .handler({ service: network.id, account: "home", again: true })
        .pipe(Effect.provide(keeperAs("web-sessions", {})));
      const first = world.events.length;
      // What connect itself says of an account web-sessions no longer lists: no time of its own.
      yield* applyWebState(
        state("home", "needs_person", { why: "signed_out" })
      );
      return { first, after: world.events.length };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, { first: 1, after: 2 });
});

const connectedTab = (id: string, checked: string) =>
  applyWebState(
    state("work", "connected", {
      checked_at: checked,
      sign_ins: [{ id, state: "connected" }],
    })
  );

const timedOutTab = () =>
  applyWebState(
    state("work", "connected", {
      checked_at: "2026-01-02T00:00:00Z",
      sign_ins: [
        { id: "previous", state: "connected" },
        { id: "current", state: "needs_person", why: "sign_in_incomplete" },
      ],
    })
  );

for (const { tab, duringWrite, timeout = false } of [
  { tab: "previous", duringWrite: false, timeout: true },
  { tab: "previous", duringWrite: false },
  { tab: "current", duringWrite: false },
  { tab: "current", duringWrite: true },
]) {
  const when = duringWrite ? "during" : "after";
  const outcome = timeout ? "times out" : "connects";
  test(`a reconnect opens ${when} the write for the ${tab} tab and ${outcome}`, async () => {
    const opening = Effect.runSync(Deferred.make<true>());
    const answer = Effect.runSync(Deferred.make<true>());
    let pauseAfterWrite = false;
    const world = makeWorld({}, ({ functionId, payload }, proceed) =>
      Effect.gen(function* afterWrite() {
        const saved = yield* proceed;
        if (
          pauseAfterWrite &&
          functionId === stateSwap.id &&
          inScope("connect.accounts")(payload)
        ) {
          // The store has committed the account. Let the start call return
          // before Connect gets the acknowledgement and records the tab result.
          pauseAfterWrite = false;
          yield* Deferred.succeed(answer, true);
          yield* Effect.yieldNow;
        }
        return saved;
      })
    );
    const { run, close } = open(world);
    const keeper = keeperAs("web-sessions", {
      beforeAnswer: Deferred.succeed(opening, true).pipe(
        Effect.andThen(Deferred.await(answer)),
        Effect.asVoid
      ),
      opened: () => ({ tab: "t1", sign_in_id: "current" }),
    });
    const result = await run(
      Effect.gen(function* reconnect() {
        yield* services.set(network.id, network);
        yield* keep("work");
        yield* connectedTab("original", "2026-01-01T00:00:00Z");
        const start = yield* Effect.forkChild(
          webSignInLive.handler({
            account: "work",
            service: network.id,
            again: true,
          })
        );
        yield* Deferred.await(opening);
        pauseAfterWrite = duringWrite;
        yield* connectedTab(tab, "2026-01-02T00:00:00Z");
        if (duringWrite) {
          assert.equal(pauseAfterWrite, false);
        } else {
          yield* Deferred.succeed(answer, true);
        }
        const { attempt } = yield* Fiber.join(start);
        if (tab === "previous") {
          yield* expectWaiting(attempt, network.id);
          const pending = yield* listAccountsLive.handler({});
          assert.equal(pending.accounts[0]?.status, "connected");
          yield* timeout
            ? timedOutTab()
            : connectedTab("current", "2026-01-03T00:00:00Z");
        }
        yield* expectEnded(
          attempt,
          network.id,
          timeout
            ? { key: "web-accounts.reason.sign-in-incomplete" }
            : { account: "work" }
        );

        const done = yield* listAccountsLive.handler({});
        assert.equal(done.accounts[0]?.status, "connected");
        const announced = world.events.length;
        yield* connectedTab("current", "2026-01-04T00:00:00Z");
        assert.equal(world.events.length, announced);
      }).pipe(Effect.provide(keeper))
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

const claim = (account: string) =>
  webClaimLive
    .handler({ site: network.id, account })
    .pipe(asWorker("web-sessions"));

for (const registered of [false, true]) {
  test(`cleanup after a failed start preserves a direct sign-in ${registered ? "after" : "before"} tab registration`, async () => {
    const world = makeWorld();
    const old = open(world);
    const made = await old.run(
      Effect.gen(function* opening() {
        yield* services.set(network.id, network);
        const { kept } = yield* keepWaitingWebAccount(
          network,
          network.id,
          "work",
          true,
          undefined,
          "first"
        );
        assert.ok(Option.isSome(kept));
        yield* claim("work");
        if (registered) {
          yield* applyWebState(state("work", "signing_in"));
        }
        return kept.value;
      })
    );
    await old.close();
    assert.ok(Exit.isSuccess(made));
    const { run, close } = open(world);
    const result = await run(
      Effect.gen(function* restarted() {
        const taken = yield* takeBackWaitingWebAccount(made.value, "first");
        if (!registered) {
          yield* applyWebState(state("work", "signing_in"));
        }
        yield* sessionOf("work");
        yield* applyWebState(state("work", "connected"));
        return { taken, listed: yield* listAccountsLive.handler({}) };
      })
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
    assert.equal(result.value.taken, false);
    assert.equal(result.value.listed.accounts[0]?.status, "connected");
    assert.ok(!JSON.stringify(result.value.listed).includes("web_start"));
  });
}

test("only the opening that made an unclaimed row can take it back", async () => {
  const { run, close } = open(makeWorld());
  const result = await run(
    Effect.gen(function* onlyCreator() {
      yield* services.set(network.id, network);
      const { kept } = yield* keepWaitingWebAccount(
        network,
        network.id,
        "work",
        true,
        undefined,
        "first"
      );
      assert.ok(Option.isSome(kept));
      const refused = yield* Effect.flip(
        webClaimLive
          .handler({ site: network.id, account: "work" })
          .pipe(asWorker("other"))
      );
      yield* webClaimLive
        .handler({ site: network.id, account: "work", opening_id: "first" })
        .pipe(asWorker("web-sessions"));
      const wrong = yield* takeBackWaitingWebAccount(kept.value, "second");
      const own = yield* takeBackWaitingWebAccount(kept.value, "first");
      const late = yield* Effect.flip(claim("work"));
      return { wrong, own, refused: refused._tag, late: late._tag };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(result.value, {
    wrong: false,
    own: true,
    refused: "NotAKeeper",
    late: "AccountNotFound",
  });
});

test("a failed retry after removal failed ends the tab without restoring the account", async () => {
  const world = makeWorld();
  const { run, close } = open(world);
  const result = await run(
    Effect.gen(function* retry() {
      yield* services.set(network.id, network);
      yield* keep("work");
      yield* connectedTab("original", "2026-01-01T00:00:00Z");
      const input = { service: network.id, account: "work" };
      world.storeDown = true;
      yield* Effect.flip(removeAccountLive.handler(input));
      world.storeDown = false;
      const { attempt } = yield* webSignInLive.handler({
        ...input,
        again: true,
      });
      yield* applyWebState(
        state("work", "connected", {
          checked_at: "2026-01-01T00:00:00Z",
          sign_ins: [{ id: "retry", state: "needs_person", why: "signed_out" }],
        })
      );
      yield* expectEnded(attempt, network.id, {
        key: "web-accounts.reason.signed-out",
      });
      return yield* listAccountsLive.handler({});
    }).pipe(
      Effect.provide(
        keeperAs("web-sessions", {
          opened: () => ({ tab: "t", sign_in_id: "retry" }),
        })
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(result.value.accounts[0]?.status, "needs_sign_in");
  const [row] = result.value.accounts;
  assert.ok(row?.services !== undefined);
  assert.match(row.reason ?? "", /could not be removed/u);
});

test("a failed direct reconnect leaves no announcement for a later routine check", async () => {
  const world = makeWorld();
  const { run, close } = open(world);
  const result = await run(
    Effect.gen(function* direct() {
      yield* services.set(network.id, network);
      yield* keep("home");
      yield* connectedOn(1);
      const checked_at = "2026-03-01T09:00:00Z";
      yield* applyWebState(
        state("home", "signing_in", { checked_at, active_sign_in: "direct" })
      );
      yield* applyWebState(
        state("home", "connected", {
          checked_at,
          active_sign_in: null,
          sign_ins: [
            { id: "direct", state: "needs_person", why: "signed_out" },
          ],
        })
      );
      yield* connectedOn(2);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(world.events.length, 1);
});

for (const connected of [false, true]) {
  test(`a failed tab cannot hide a later direct success for a ${connected ? "connected" : "waiting"} account`, async () => {
    const world = makeWorld();
    const { run, close } = open(world);
    const result = await run(
      Effect.gen(function* laterSuccess() {
        yield* services.set(network.id, network);
        yield* keep("work");
        const first = "2026-01-01T00:00:00Z";
        if (connected) {
          yield* connectedTab("original", first);
        }
        const { attempt } = yield* webSignInLive.handler({
          account: "work",
          service: network.id,
          again: true,
        });
        const before = world.events.length;
        const failed = {
          id: "retry",
          state: "needs_person" as const,
          why: "sign_in_incomplete",
        };
        if (connected) {
          yield* applyWebState(
            state("work", "signing_in", {
              active_sign_in: "direct",
              checked_at: first,
              sign_ins: [failed],
            })
          );
        }
        const success = state("work", "connected", {
          active_sign_in: null,
          checked_at: "2026-01-02T00:00:00Z",
          sign_ins: [failed, { id: "direct", state: "connected" }],
        });
        yield* applyWebState(success);
        yield* applyWebState(success);
        yield* expectEnded(attempt, network.id, {
          key: "web-accounts.reason.sign-in-incomplete",
        });
        return {
          events: world.events.slice(before).map((event) => event.status),
          chosen: Option.getOrUndefined(yield* chosenDefault(network.id)),
        };
      }).pipe(
        Effect.provide(
          keeperAs("web-sessions", {
            opened: () => ({ tab: "t", sign_in_id: "retry" }),
          })
        )
      )
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
    assert.deepEqual(result.value, { events: ["connected"], chosen: "work" });
  });
}

/** Renames a website account, as the page does. */
const renameTo = (account: string, to: string) =>
  renameAccountLive.handler({ account, service: network.id, to });

const names = listAccountsLive
  .handler({})
  .pipe(
    Effect.map(({ accounts }) =>
      accounts.map((row) => [row.account, row.title, row.display_name])
    )
  );

test("a website account is renamed in what is shown alone, back again too, and two never share a name", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* renames() {
      yield* services.set(network.id, network);
      yield* keep("main");
      yield* keepWaitingWebAccount(network, "network", "work", true);
      const renamed = yield* renameTo("work", "2026");
      assert.equal(renamed.account, "work");
      assert.deepEqual(yield* names, [
        ["main", undefined, "Network"],
        ["work", "2026", "2026"],
      ]);
      const taken = yield* Effect.flip(renameTo("main", "2026"));
      assert.equal(taken._tag, "NameTaken");
      // Nor does a new account get a name another one is shown under.
      const made = yield* keepWaitingWebAccount(
        network,
        "network",
        "2026",
        true
      );
      assert.ok(Option.isNone(made.kept));
      yield* renameTo("work", "work");
      return yield* names;
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [
    ["main", undefined, "Network"],
    ["work", undefined, "work"],
  ]);
});

test("a website account's title from before connect noted whose each was leads no call, and its next one does", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* before() {
      yield* services.set(network.id, network);
      yield* keep("main");
      // As the connect from before wrote it: the title, and no note.
      yield* modifyAccount({ account: "main", service: network.id }, (stored) =>
        Option.some({ ...stored, title: "work" })
      );
      const read = (account: string) =>
        getAccountLive.handler({ account, service: network.id });
      const refused = yield* Effect.flip(read("work"));
      assert.equal(refused._tag, "AccountNotFound");
      assert.deepEqual("available" in refused ? refused.available : undefined, [
        "main",
      ]);
      assert.equal((yield* read("main")).display_name, "work");
      yield* renameTo("main", "job");
      assert.equal((yield* read("job")).account, "main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a keeper reaches a website account by its stored name alone, so no session is kept under a title", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* byTitle() {
      yield* services.set(network.id, network);
      yield* keep("main");
      yield* renameTo("main", "work");
      const refused = yield* Effect.flip(sessionOf("work"));
      assert.equal(refused._tag, "AccountNotFound");
      yield* sessionOf("main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    [...world.secrets.keys()].filter((name) => name.startsWith("connect.web.")),
    ["connect.web.network.main"]
  );
});

const FIRST = "2026-01-01T00:00:00Z";
const SECOND = "2026-01-02T00:00:00Z";

/** The open sign-in of the first account, as connect's list answers it to a worker. */
const openFor = (worker: string) =>
  listAccountsLive.handler({}).pipe(
    asWorker(worker),
    Effect.map(({ accounts }) => accounts[0]?.signing_in)
  );

const saysOpen = (change: Partial<WebState>, known?: OpenBeforeRead) =>
  applyWebState(state("me", "signing_in", change), undefined, known);

/** An account a click just made, with the sign-in that click opened, `one`. */
const openedFirst = Effect.gen(function* first() {
  yield* services.set(network.id, network);
  const { kept } = yield* keepWaitingWebAccount(
    network,
    "network",
    "me",
    false,
    undefined,
    "start"
  );
  assert.ok(Option.isSome(kept));
  yield* keepOpened(kept.value, { id: "one", tab: "tab-one" }, "start");
});

test("an open sign-in stays on the account for the page alone, until the list says it ended or its time is up", async () => {
  const { close, run } = open(makeWorld());
  // Nothing is lost with an account that never had a session: Cancel ends it with this sign-in.
  const shown = {
    first: true,
    id: "one",
    tab: "tab-one",
    until: "1970-01-01T00:10:00.000Z",
  };
  const opened = {
    active_sign_in: "one",
    active_tab: shown.tab,
    active_until: shown.until,
  };
  const exit = await run(
    Effect.gen(function* waits() {
      yield* openedFirst;
      yield* saysOpen(opened);
      assert.deepEqual(yield* openFor("browser:tab"), shown);
      assert.equal(yield* openFor("todoist"), undefined);
      // A list read before this sign-in opened does not close it.
      yield* saysOpen({ active_sign_in: null }, new Map());
      assert.deepEqual(yield* openFor("browser:tab"), shown);
      // One read while it was open does.
      const known = openBeforeRead(yield* accountsOf());
      yield* saysOpen({ active_sign_in: null }, known);
      assert.equal(yield* openFor("browser:tab"), undefined);
      yield* saysOpen({ ...opened, active_sign_in: "two" });
      yield* TestClock.adjust("11 minutes");
      assert.equal(yield* openFor("browser:tab"), undefined);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an open sign-in web-sessions no longer knows goes, a late list does not bring one back, and a failed start leaves no account", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* ends() {
      yield* services.set(network.id, network);
      yield* keep("me");
      yield* saysOpen({ active_sign_in: "one", checked_at: SECOND });
      yield* reconcileWebAccounts("network").pipe(
        Effect.provide(keeperAs("web-sessions", { accounts: () => [] }))
      );
      assert.equal(yield* openFor("browser:tab"), undefined);
      // Read while one was open, answered after it ended, and after another opened.
      yield* saysOpen({ active_sign_in: "one" });
      const known = openBeforeRead(yield* accountsOf());
      yield* saysOpen({ active_sign_in: null }, known);
      yield* saysOpen({ active_sign_in: "one" }, known);
      assert.equal(yield* openFor("browser:tab"), undefined);
      yield* saysOpen({ active_sign_in: "two", active_tab: "tab-two" });
      yield* saysOpen({ active_sign_in: "one" }, known);
      assert.deepEqual(yield* openFor("browser:tab"), {
        id: "two",
        tab: "tab-two",
      });
      yield* applyWebState(
        state("me", "connected", { active_sign_in: null, checked_at: SECOND })
      );
      yield* saysOpen({ active_sign_in: "one", checked_at: FIRST });
      assert.equal(yield* openFor("browser:tab"), undefined);
      const made = yield* keepWaitingWebAccount(
        network,
        "network",
        "new",
        false,
        undefined,
        "start"
      );
      assert.ok(Option.isSome(made.kept));
      yield* applyWebState(
        state("new", "signing_in", { active_sign_in: "two" })
      );
      const taken = yield* takeBackWaitingWebAccount(made.kept.value, "start");
      assert.equal(taken, true);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** Cancel on the page's row, for the sign-in that row showed. */
const cancel = (signIn: string) =>
  webCancelLive.handler({ account: "me", service: "network", sign_in: signIn });

/** The same, listed by web-sessions since. */
const firstSignIn = Effect.andThen(
  openedFirst,
  saysOpen({ active_sign_in: "one", active_tab: "tab-one" })
);

test("Cancel ends the account a press on the page just made, which no list has told of yet", async () => {
  const forgotten: unknown[] = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* pressed() {
      yield* services.set(network.id, network);
      yield* webSignInLive.handler({ account: "me", service: "network" });
      const shown = yield* openFor("browser:tab");
      const answer = yield* cancel("one");
      return { answer, left: (yield* accountsOf()).length, shown };
    }).pipe(
      Effect.provide(
        keeperAs("web-sessions", {
          forgotten,
          opened: () => ({ sign_in_id: "one", tab: "tab-one" }),
        })
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    answer: { cancelled: true },
    left: 0,
    shown: { first: true, id: "one", tab: "tab-one" },
  });
  assert.deepEqual(forgotten, [{ account: "me", site: "network" }]);
});

test("Cancel on a first sign-in ends it with its account, closes it at web-sessions, and is no error once it is gone", async () => {
  const forgotten: unknown[] = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* cancels() {
      yield* firstSignIn;
      const ended = yield* cancel("one");
      const { accounts } = yield* listAccountsLive.handler({});
      const again = yield* cancel("one");
      return { accounts, again, ended };
    }).pipe(Effect.provide(keeperAs("web-sessions", { forgotten })))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    accounts: [],
    again: { cancelled: false },
    ended: { cancelled: true },
  });
  assert.deepEqual(forgotten, [{ account: "me", site: "network" }]);
  assert.deepEqual(
    world.events.map(({ status }) => status),
    ["removed"]
  );
});

for (const [how, startsAgain] of [
  [
    "on the page",
    webSignInLive
      .handler({ account: "me", again: true, service: "network" })
      .pipe(Effect.asVoid),
  ],
  [
    "by a keeper",
    webClaimLive
      .handler({ account: "me", site: "network" })
      .pipe(asWorker("web-sessions"), Effect.asVoid),
  ],
] as const) {
  test(`Cancel keeps an account that was there before its sign-in was started again ${how}, though it never had a session`, async () => {
    const forgotten: unknown[] = [];
    const world = makeWorld();
    const { close, run } = open(world);
    const exit = await run(
      Effect.gen(function* oldAccount() {
        yield* firstSignIn;
        // Nobody finished that one: it ended by itself, days ago.
        const known = openBeforeRead(yield* accountsOf());
        yield* saysOpen({ active_sign_in: null }, known);
        yield* startsAgain;
        yield* saysOpen({ active_sign_in: "two", active_tab: "tab-two" });
        // As the page reads it, also after a reload: nothing there offers to end it with the account.
        const shown = yield* openFor("browser:tab");
        const answer = yield* cancel("two");
        const { accounts } = yield* listAccountsLive.handler({});
        return { answer, kept: accounts.map(({ account }) => account), shown };
      }).pipe(
        Effect.provide(
          keeperAs("web-sessions", {
            forgotten,
            opened: () => ({ sign_in_id: "two", tab: "tab-two" }),
          })
        )
      )
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value.shown?.id, "two");
    assert.equal(exit.value.shown.first, undefined);
    assert.deepEqual(exit.value.answer, { cancelled: false });
    assert.deepEqual(exit.value.kept, ["me"]);
    assert.deepEqual(forgotten, []);
    assert.deepEqual(world.events, []);
  });
}

/** Sign in again on the page, whose own sign-in web-sessions then lists as `two`. */
const signsInAgain = webSignInLive
  .handler({ account: "me", again: true, service: "network" })
  .pipe(
    Effect.andThen(saysOpen({ active_sign_in: "two", active_tab: "tab-two" }))
  );

/** The account's session, saved by a sign-in that finished. */
const connects = Effect.andThen(
  sessionOf("me"),
  applyWebState(state("me", "connected", { active_sign_in: null }))
);

const needsSignIn = applyWebState(
  state("me", "needs_person", { active_sign_in: null, why: "signed_out" })
);

for (const [what, before] of [
  ["whose first sign-in is only half done", Effect.void],
  [
    "whose first sign-in ended without a session",
    applyWebState(
      state("me", "needs_person", {
        active_sign_in: null,
        why: "sign_in_incomplete",
      })
    ),
  ],
  ["whose session expired", Effect.andThen(connects, needsSignIn)],
  ["that still works", connects],
  [
    "that was signed in again before, half done too",
    Effect.andThen(connects, Effect.andThen(needsSignIn, signsInAgain)),
  ],
] as const) {
  test(`after Sign in again no Cancel removes an account ${what}, also once connect and the page start over`, async () => {
    const forgotten: unknown[] = [];
    const world = makeWorld();
    const keeper = keeperAs("web-sessions", {
      forgotten,
      opened: () => ({ sign_in_id: "two", tab: "tab-two" }),
    });
    /** Cancel for each sign-in a page may still show, an old window's among them. */
    const cancels = Effect.gen(function* everyCancel() {
      const shown = yield* openFor("browser:tab");
      const answers = [yield* cancel("two"), yield* cancel("one")];
      const { accounts } = yield* listAccountsLive.handler({});
      return {
        answers,
        first: shown?.first,
        kept: accounts.map(({ account }) => account),
      };
    });
    const untouched = {
      answers: [{ cancelled: false }, { cancelled: false }],
      first: undefined,
      kept: ["me"],
    };
    const here = open(world);
    const exit = await here.run(
      Effect.gen(function* again() {
        yield* firstSignIn;
        yield* before;
        yield* signsInAgain;
        return yield* cancels;
      }).pipe(Effect.provide(keeper))
    );
    await here.close();
    const later = open(world);
    const after = await later.run(cancels.pipe(Effect.provide(keeper)));
    await later.close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value, untouched);
    assert.ok(Exit.isSuccess(after), String(after));
    assert.deepEqual(after.value, untouched);
    assert.deepEqual(forgotten, []);
    assert.equal(
      world.events.some(({ status }) => status === "removed"),
      false
    );
  });
}

test("a list that does not say which sign-in is open keeps no account at the mercy of one whose time is up", async () => {
  const forgotten: unknown[] = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* timeUp() {
      yield* openedFirst;
      yield* saysOpen({
        active_sign_in: "one",
        active_until: "1970-01-01T00:10:00.000Z",
      });
      assert.equal((yield* openFor("browser:tab"))?.first, true);
      yield* TestClock.adjust("11 minutes");
      // As an old web-sessions lists the next one, which somebody else started.
      yield* saysOpen({});
      const answer = yield* cancel("one");
      return { answer, left: (yield* accountsOf()).length };
    }).pipe(
      Effect.provide(
        Layer.merge(keeperAs("web-sessions", { forgotten }), TestClock.layer())
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { answer: { cancelled: false }, left: 1 });
  assert.deepEqual(forgotten, []);
});

test("a sign-in opened by another press than the one that made the account is not said to have made it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* another() {
      yield* openedFirst;
      const [record] = yield* accountsOf();
      assert.ok(record !== undefined);
      yield* keepOpened(record, { id: "two", tab: "tab-two" }, "another");
      return {
        answer: yield* cancel("two"),
        open: yield* openFor("browser:tab"),
      };
    }).pipe(Effect.provide(keeperAs("web-sessions", {})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    answer: { cancelled: false },
    open: { id: "two", tab: "tab-two" },
  });
});

test("Cancel leaves an account that connected before it arrived, with its session", async () => {
  const forgotten: unknown[] = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* tooLate() {
      yield* firstSignIn;
      yield* sessionOf("me");
      yield* applyWebState(state("me", "connected", { active_sign_in: null }));
      const answer = yield* cancel("one");
      return { answer, listed: yield* listAccountsLive.handler({}) };
    }).pipe(Effect.provide(keeperAs("web-sessions", { forgotten })))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.answer, { cancelled: false });
  assert.equal(exit.value.listed.accounts[0]?.status, "connected");
  assert.equal(world.secrets.has("connect.web.network.me"), true);
  assert.deepEqual(forgotten, []);
});

test("Cancel leaves a sign-in whose session is being saved, which then connects", async () => {
  const forgotten: unknown[] = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* saving() {
      yield* firstSignIn;
      // The keeper has the session's place, and connect has not heard how the sign-in ended.
      yield* sessionOf("me");
      const answer = yield* cancel("one");
      yield* applyWebState(state("me", "connected", { active_sign_in: null }));
      return { answer, listed: yield* listAccountsLive.handler({}) };
    }).pipe(Effect.provide(keeperAs("web-sessions", { forgotten })))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.answer, { cancelled: false });
  assert.equal(exit.value.listed.accounts[0]?.status, "connected");
  assert.equal(world.secrets.has("connect.web.network.me"), true);
  assert.deepEqual(forgotten, []);
});

for (const nth of [1, 2]) {
  test(`a session placed right after Cancel's read ${nth} of the account keeps the account`, async () => {
    // Cancel holds the suite's lock, and a keeper's save does not wait for it: the save lands
    // between what Cancel read and what it writes.
    let placing: Effect.Effect<void> | undefined;
    let reads = 0;
    const world = makeWorld({}, ({ functionId, payload }, proceed) =>
      Effect.gen(function* between() {
        const answer = yield* proceed;
        if (
          placing !== undefined &&
          functionId === stateGet.id &&
          inScope("connect.accounts")(payload)
        ) {
          reads += 1;
        }
        if (placing !== undefined && reads === nth) {
          const now = placing;
          placing = undefined;
          yield* now;
        }
        return answer;
      })
    );
    const { close, run } = open(world);
    const exit = await run(
      Effect.gen(function* raced() {
        yield* firstSignIn;
        const context =
          yield* Effect.context<
            Effect.Services<ReturnType<typeof sessionOf>>
          >();
        placing = sessionOf("me").pipe(
          Effect.provideContext(context),
          Effect.orDie,
          Effect.asVoid
        );
        const answer = yield* cancel("one");
        yield* applyWebState(
          state("me", "connected", { active_sign_in: null })
        );
        return { answer, listed: yield* listAccountsLive.handler({}) };
      }).pipe(Effect.provide(keeperAs("web-sessions", {})))
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value.answer, { cancelled: false });
    assert.equal(exit.value.listed.accounts[0]?.status, "connected");
  });
}

test("a sign-in only web-sessions' list tells of is never ended with the account, nor is it by a Cancel for the older one", async () => {
  const forgotten: unknown[] = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* older() {
      yield* firstSignIn;
      yield* saysOpen({ active_sign_in: "two", active_tab: "tab-two" });
      const answers = [yield* cancel("one"), yield* cancel("two")];
      return { answers, open: yield* openFor("browser:tab") };
    }).pipe(Effect.provide(keeperAs("web-sessions", { forgotten })))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    answers: [{ cancelled: false }, { cancelled: false }],
    open: { id: "two", tab: "tab-two" },
  });
  assert.deepEqual(forgotten, []);
});
