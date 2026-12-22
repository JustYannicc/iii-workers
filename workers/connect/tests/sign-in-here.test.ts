// A sign-in in iii's browser from the Connections page: connect asks the browser before anyone
// clicks whether it would open a sign-in tab for exactly connect's path; it starts the sign-in
// itself and opens the consent page in a tab allowed back to connect's own path only, on one
// checked https address, for exactly as long as the sign-in lives; the page gets the tab and
// nothing of the sign-in; the callback is taken only from that tab, finishes the sign-in once and
// closes the tab, even when it comes before the browser answered; a tab the browser will not open
// leaves nothing behind and says why in connect's words.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber } from "effect";
import type { Layer } from "effect";
import { CurrentInvocation, implement, serve, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { PublicUrl, services, signsInAt } from "../src/accounts.ts";
import {
  browserCanStart,
  browserSessions,
  browserStart,
  browserStop,
  functionsList,
  workersList,
} from "../src/callees.ts";
import { signInEnded } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import { registerDeclared, replaceConsentLive } from "../src/declared.ts";
import { listAccountsLive } from "../src/functions.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { callbackPageLive } from "../src/routes.ts";
import { knowService } from "../src/said.ts";
import {
  canSignInHereLive,
  SESSION_HEADER,
  signInHereLive,
} from "../src/sign-in-here.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { expectEnded, expectWaiting } from "./attempt-checks.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const tasks = provider.service;
knowService(tasks);

const keyed: Service = {
  api: { base_url: "https://keyed.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "keyed",
  name: "Keyed",
};
knowService(keyed);

/** connect's public address, as configured: https, so a sign-in may open in iii's browser. */
const HUB = "https://hub.example.com:3111";
/** What the browser's operator listed for connect: its own path on the hub, nothing wider. */
const LISTED = `${HUB}/connect/`;
const CONFIGURED: WorldOptions = { public_url: HUB };

/** `base` with a user name in it, as an address may carry one. */
const withUser = (base: string) => {
  const url = new URL(base);
  url.username = "name";
  return url.href;
};

/** What the browser writes in words: never to be seen in anything connect answers. */
const PLANTED = "PLANTED-browser-words-5c1e";

interface Browser {
  /** answers: opens the tab; refuses: fails the call, as for an `allow` not listed; errs: opens and reports an error. */
  readonly start?: "answers" | "refuses" | "errs";
  /** Held until the test lets the browser answer the start. */
  readonly answerWhen?: Deferred.Deferred<boolean>;
  readonly running?: boolean;
  /** What can-start answers: absent for a browser without it, `fails` for a call that fails. */
  readonly canStart?:
    | "absent"
    | "fails"
    | { readonly granted: boolean; readonly exception_tabs?: number };
  /** Who the browser says started its tabs. */
  readonly starter?: string;
  readonly started: (typeof browserStart.input.Type)[];
  readonly asked: (typeof browserCanStart.input.Type)[];
  readonly stopped: string[];
  /** What connect raised as connect::accounts::on-sign-in-ended. */
  readonly ended: (typeof signInEnded.input.Type)[];
}

const browser = (given: Partial<Browser> = {}): Browser => ({
  asked: [],
  canStart: { exception_tabs: 1, granted: true },
  running: true,
  start: "answers",
  started: [],
  starter: "connect",
  ended: [],
  stopped: [],
  ...given,
});

/** iii's browser as the engine shows it, served by the worker named browser. */
const browserAs = (seen: Browser): Layer.Layer<never, never, IIIWorker> => {
  const offered = [
    browserStart.id,
    browserStop.id,
    browserSessions.id,
    ...(seen.canStart === "absent" ? [] : [browserCanStart.id]),
  ];
  const tabsOpen = new Set<string>();
  return serve(
    // As the engine lists them: an internal function (can-start) only when asked for.
    implement(functionsList, (input) =>
      Effect.succeed({
        functions:
          seen.running === true
            ? offered.flatMap((id) =>
                id !== browserCanStart.id || input.include_internal === true
                  ? [{ function_id: id, worker_name: "browser" }]
                  : []
              )
            : [],
      })
    ),
    implement(workersList, () =>
      Effect.succeed({
        workers:
          seen.running === true
            ? [{ name: "browser", status: "connected" }]
            : [],
      })
    ),
    implement(browserCanStart, (input) =>
      Effect.suspend(() => {
        seen.asked.push(input);
        const answer = seen.canStart;
        if (answer === "fails" || answer === "absent" || answer === undefined) {
          return Effect.die(new Error(PLANTED));
        }
        return Effect.succeed(answer);
      })
    ),
    implement(browserStart, (input) =>
      Effect.gen(function* starts() {
        seen.started.push(input);
        if (seen.answerWhen !== undefined) {
          yield* Deferred.await(seen.answerWhen);
        }
        if (seen.start === "refuses") {
          return yield* Effect.die(new Error(PLANTED));
        }
        const tab = seen.start === "errs" ? "tab-err" : "tab-1";
        tabsOpen.add(tab);
        return seen.start === "errs"
          ? { error: PLANTED, session_id: tab }
          : { session_id: tab };
      })
    ),
    implement(browserSessions, () =>
      Effect.sync(() => ({
        sessions: [...tabsOpen].map((tab) => ({
          host_exception: true,
          host_exception_starter: seen.starter ?? null,
          session_id: tab,
        })),
      }))
    ),
    // connect's own event, as an observer sees what connect raised.
    implement(signInEnded, (input) =>
      Effect.sync(() => {
        seen.ended.push(input);
        return input;
      })
    ),
    implement(browserStop, (input) =>
      Effect.sync(() => {
        tabsOpen.delete(input.session_id);
        seen.stopped.push(input.session_id);
        return { ok: true };
      })
    )
  );
};

/** The callback page as the http worker calls it, from the tab `tab` names (none: no header). */
const cameBack = (params: Record<string, string>, tab?: string) =>
  callbackPageLive
    .handler({
      headers: tab === undefined ? {} : { [SESSION_HEADER]: tab },
      query_params: params,
    })
    .pipe(
      Effect.provideService(CurrentInvocation, {
        caller: { function: undefined, invocation: undefined, worker: "http" },
        functionId: "connect::pages::callback",
        invocationId: "test",
        within: undefined,
      })
    );

/** The account `work` of Tasks, as connect lists it now. */
const work = Effect.gen(function* work() {
  const { accounts } = yield* listAccountsLive.handler({});
  return accounts.find((each) => each.account === "work");
});

test("sign-in-here opens the selected OAuth client instead of the default", async () => {
  const seen = browser();
  const { close, run } = open(
    makeWorld({ ...CONFIGURED, public_address: HUB })
  );
  const exit = await run(
    Effect.gen(function* selected() {
      yield* services.set(tasks.id, tasks);
      yield* addClientLive.handler({
        client_id: "first",
        name: "First",
        suite: tasks.id,
      });
      const other = yield* addClientLive.handler({
        client_id: "second",
        name: "Second",
        suite: tasks.id,
      });
      const input = {
        account: "work",
        client_ref: other.client_ref,
        service: tasks.id,
      };
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      assert.deepEqual(review.registration, {
        id: "second",
        ref: other.client_ref,
      });
      const stale = yield* signInHereLive
        .handler({
          account: "work",
          service: tasks.id,
          confirm: review.confirm,
        })
        .pipe(Effect.flip);
      assert.equal(stale._tag, "SignInFailed");
      assert.equal(seen.started.length, 0);
      return yield* signInHereLive.handler({
        ...input,
        confirm: review.confirm,
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [asked] = seen.started;
  assert.ok(asked);
  assert.equal(new URL(asked.url).searchParams.get("client_id"), "second");
});

test("the consent page opens in iii's browser, allowed back to connect's path only, on one address, for the sign-in's lifetime", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* opens() {
      yield* services.set(tasks.id, tasks);
      return yield* signInHereLive.handler({
        account: "work",
        service: tasks.id,
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const answer = exit.value;
  assert.ok(answer.outcome === "opened");
  assert.deepEqual(Object.keys(answer).toSorted(), [
    "account",
    "attempt",
    "expires_at",
    "outcome",
    "tab",
  ]);
  assert.equal(answer.tab, "tab-1");
  assert.equal(answer.account, "work");
  // The browser was asked first, for exactly connect's path.
  assert.deepEqual(seen.asked, [{ allow: [LISTED] }]);
  const [asked] = seen.started;
  assert.ok(asked !== undefined);
  assert.deepEqual(asked.allow, [LISTED]);
  // The person's own profile unless they asked for a private tab.
  assert.equal(asked.incognito, false);
  const consent = new URL(asked.url);
  assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
  // The service sends the tab back to the same address the tab may reach.
  assert.equal(
    consent.searchParams.get("redirect_uri"),
    `${HUB}/connect/callback`
  );
  // The tab lives as long as the sign-in: the default ten minutes, give or take the run.
  const lifetime = Date.parse(answer.expires_at) - Date.now();
  assert.ok(asked.ttl_ms <= 10 * 60_000 && asked.ttl_ms > 9 * 60_000);
  assert.ok(Math.abs(lifetime - asked.ttl_ms) < 5000);
  // Nothing of the sign-in reaches the page: not its state, not where the consent page is.
  const said = JSON.stringify(answer);
  for (const kept of [
    consent.searchParams.get("state") ?? "-",
    consent.searchParams.get("code_challenge") ?? "-",
    consent.origin,
  ]) {
    assert.equal(said.includes(kept), false, kept);
  }
});

test("a private tab is asked for when the person wants one", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* opens() {
      yield* services.set(tasks.id, tasks);
      return yield* signInHereLive.handler({
        account: "other",
        private: true,
        service: tasks.id,
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(seen.started[0]?.incognito, true);
});

test("the callback from its tab finishes the sign-in once and closes the tab; the same address again does nothing", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* finishes() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const back = provider.consent(asked.url);
      const page = yield* cameBack(back, "tab-1");
      yield* waitFor(
        "the sign-in's tab to close",
        () => seen.stopped.length > 0,
        {
          within: "5 seconds",
        }
      );
      const again = yield* cameBack(back, "tab-1");
      return { again, account: yield* work, page };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account?.status, "connected");
  assert.deepEqual(seen.stopped, ["tab-1"]);
  assert.equal(exit.value.page.status_code, 200);
  assert.ok(JSON.stringify(exit.value.again).includes("already finished"));
});

test("a callback that comes before the browser answered waits for its tab, finishes, and the tab closes", async () => {
  const answerWhen = Deferred.makeUnsafe<boolean>();
  const seen = browser({ answerWhen });
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* fast() {
      yield* services.set(tasks.id, tasks);
      const opening = yield* signInHereLive
        .handler({ account: "work", service: tasks.id })
        .pipe(Effect.forkChild);
      yield* waitFor("the browser to be asked", () => seen.started.length > 0, {
        within: "5 seconds",
      });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      // The service sends the tab back while connect still waits for the browser's answer.
      // Started at once, so it runs up to where it waits for the browser's answer before that comes.
      const coming = yield* cameBack(provider.consent(asked.url), "tab-1").pipe(
        Effect.forkChild({ startImmediately: true })
      );
      yield* Deferred.succeed(answerWhen, true);
      yield* Fiber.join(opening);
      const page = yield* Fiber.join(coming);
      yield* waitFor(
        "the sign-in's tab to close",
        () => seen.stopped.length > 0,
        {
          within: "5 seconds",
        }
      );
      return { account: yield* work, page };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.page.status_code, 200);
  assert.equal(exit.value.account?.status, "connected");
  assert.deepEqual(seen.stopped, ["tab-1"]);
});

/** A sign-in started here, and its consent coming back from `from` (none: no header) first. */
const comesBackFrom = async (from: string | undefined) => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* forged() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const back = provider.consent(asked.url);
      const refused = yield* cameBack(back, from);
      // A sign-in connect does not know at all, for the answer to compare with.
      const unknown = yield* cameBack(
        { ...back, state: "not-a-sign-in" },
        from
      );
      const before = yield* work;
      // The sign-in is still there for its own tab.
      const page = yield* cameBack(back, "tab-1");
      return { before, page, refused, unknown };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, page, refused, unknown } = exit.value;
  // One answer for both, so nothing is learned from the difference.
  assert.equal(refused.status_code, unknown.status_code);
  assert.equal(refused.body, unknown.body);
  assert.equal(before, undefined);
  assert.equal(page.status_code, 200);
};

test("a callback without the browser's header is refused and leaves the sign-in waiting for its tab", async () => {
  await comesBackFrom(undefined);
});

test("a callback naming another tab is refused and leaves the sign-in waiting for its tab", async () => {
  await comesBackFrom("tab-other");
});

test("a callback from a tab the browser does not list as connect's is refused", async () => {
  const seen = browser({ starter: "someone-else" });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* notConnects() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      return yield* cameBack(provider.consent(asked.url), "tab-1");
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 400);
});

/** A sign-in whose tab the browser would not open, as `start` says, and its consent coming back anyway. */
const refusedBy = async (start: "refuses" | "errs") => {
  const seen = browser({ start });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* refused() {
      yield* services.set(tasks.id, tasks);
      const answer = yield* signInHereLive.handler({
        account: "work",
        service: tasks.id,
      });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      // The consent page was never shown: its sign-in is gone, so coming back with it is refused.
      const page = yield* cameBack(provider.consent(asked.url));
      return { answer, page };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, page } = exit.value;
  assert.ok(answer.outcome === "elsewhere");
  assert.equal(answer.why, "not_allowed");
  assert.equal(JSON.stringify(answer).includes(PLANTED), false);
  assert.equal(JSON.stringify(page).includes("took too long"), true);
  return seen;
};

test("a tab the browser refuses opens nothing, forgets the sign-in and says why in connect's words", async () => {
  const seen = await refusedBy("refuses");
  assert.deepEqual(seen.stopped, []);
});

test("a tab the browser opens with an error is closed again, and the sign-in forgotten", async () => {
  const seen = await refusedBy("errs");
  assert.deepEqual(seen.stopped, ["tab-err"]);
});

/** What can-sign-in-here answers for Tasks with this browser and these choices. */
const readiness = async (seen: Browser, world: WorldOptions = CONFIGURED) => {
  const { close, run } = open(makeWorld(world));
  const exit = await run(
    Effect.gen(function* ready() {
      yield* services.set(tasks.id, tasks);
      return yield* canSignInHereLive.handler({ service: tasks.id });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(JSON.stringify(exit.value).includes(PLANTED), false);
  return exit.value;
};

/** Why Tasks's sign-in cannot open in iii's browser with this browser and these choices. */
const whyNot = async (seen: Browser, world: WorldOptions = CONFIGURED) => {
  const answer = await readiness(seen, world);
  return answer.why;
};

test("ready only when the browser says it would open connect's sign-in tab", async () => {
  assert.deepEqual(await readiness(browser()), { ready: true });
  assert.equal(
    await whyNot(browser({ canStart: { exception_tabs: 1, granted: false } })),
    "not_allowed"
  );
});

test("not ready, and why, when the browser cannot say yes", async () => {
  assert.equal(await whyNot(browser({ running: false })), "no_browser");
  assert.equal(await whyNot(browser({ canStart: "absent" })), "unsupported");
  assert.equal(
    await whyNot(browser({ canStart: { granted: true } })),
    "unsupported"
  );
  assert.equal(await whyNot(browser({ canStart: "fails" })), "unknown");
});

test("not ready without a configured https public_url; http on this machine only where the operator allows it", async () => {
  // Unset: the http worker's own address is never used for it.
  assert.equal(await whyNot(browser(), {}), "not_configured");
  const local = { public_url: "http://127.0.0.1:3111" };
  assert.equal(await whyNot(browser(), local), "not_configured");
  assert.equal(
    await whyNot(browser(), { public_url: "http://hub.example.com" }),
    "not_configured"
  );
  assert.deepEqual(
    await readiness(browser(), { ...local, sign_in_here_loopback: true }),
    { ready: true }
  );
  assert.equal(
    await whyNot(browser(), {
      public_url: "http://hub.example.com",
      sign_in_here_loopback: true,
    }),
    "not_configured"
  );
  // An empty query or fragment parses to none, yet would put connect's path after it; a path of
  // its own sends the service back where connect does not answer.
  const odd = [
    "https://hub.example.com?",
    "https://hub.example.com#",
    "https://hub.example.com/?x=1",
    "https://hub.example.com/iii",
    // Credentials in the address.
    withUser(HUB),
  ];
  const answers = await Promise.all(
    odd.map(async (given) => await whyNot(browser(), { public_url: given }))
  );
  assert.deepEqual(
    answers,
    odd.map(() => "not_configured")
  );
});

test("a key service, and one that does not say it checks PKCE, never open in iii's browser", async () => {
  const unchecked: Service = {
    ...tasks,
    auth: { ...tasks.auth, checks_pkce: false },
    id: "unchecked",
    name: "Unchecked",
  };
  knowService(unchecked);
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* refuses() {
      yield* services.set(unchecked.id, unchecked);
      yield* services.set(keyed.id, keyed);
      return {
        key: yield* canSignInHereLive.handler({ service: keyed.id }),
        pkce: yield* canSignInHereLive.handler({ service: unchecked.id }),
        signIn: yield* signInHereLive.handler({
          account: "work",
          service: unchecked.id,
        }),
      };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.key.why, "not_oauth");
  assert.equal(exit.value.pkce.why, "no_pkce");
  assert.equal(exit.value.signIn.outcome, "elsewhere");
  assert.deepEqual(seen.started, []);
});

test("a callback that waits longer than the browser takes to answer asks again by itself, then finishes and closes the tab", async () => {
  const answerWhen = Deferred.makeUnsafe<boolean>();
  const seen = browser({ answerWhen });
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* slow() {
      yield* services.set(tasks.id, tasks);
      const opening = yield* signInHereLive
        .handler({ account: "work", service: tasks.id })
        .pipe(Effect.forkChild);
      yield* waitFor("the browser to be asked", () => seen.started.length > 0, {
        within: "5 seconds",
      });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const back = provider.consent(asked.url);
      // The browser has not answered within the callback's wait: the page asks again by itself.
      const first = yield* cameBack(back, "tab-1");
      const meanwhile = yield* work;
      yield* Deferred.succeed(answerWhen, true);
      yield* Fiber.join(opening);
      // Its own retry, now that the browser said which tab it is.
      const again = yield* cameBack(back, "tab-1");
      yield* waitFor(
        "the sign-in's tab to close",
        () => seen.stopped.length > 0,
        {
          within: "5 seconds",
        }
      );
      return { account: yield* work, again, first, meanwhile };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, again, first, meanwhile } = exit.value;
  assert.equal(first.status_code, 200);
  assert.equal(first.headers.refresh, "2");
  assert.ok(JSON.stringify(first.body).includes("Finishing the sign-in"));
  assert.equal(meanwhile, undefined);
  assert.equal(again.status_code, 200);
  assert.equal(account?.status, "connected");
  assert.deepEqual(seen.stopped, ["tab-1"]);
});

test("a start that is given up answers a waiting callback at once and forgets the sign-in", async () => {
  const answerWhen = Deferred.makeUnsafe<boolean>();
  const seen = browser({ answerWhen });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* givenUp() {
      yield* services.set(tasks.id, tasks);
      const opening = yield* signInHereLive
        .handler({ account: "work", service: tasks.id })
        .pipe(Effect.forkChild);
      yield* waitFor("the browser to be asked", () => seen.started.length > 0, {
        within: "5 seconds",
      });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const back = provider.consent(asked.url);
      const coming = yield* cameBack(back, "tab-1").pipe(
        Effect.forkChild({ startImmediately: true })
      );
      yield* Fiber.interrupt(opening);
      const answered = yield* Fiber.join(coming);
      const unknown = yield* cameBack({ ...back, state: "not-a-sign-in" });
      return { answered, unknown };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answered, unknown } = exit.value;
  assert.equal(answered.status_code, unknown.status_code);
  assert.equal(answered.body, unknown.body);
});

/** A sign-in here whose consent comes back with `back` changed as given, from its own tab. */
const endsWith = async (
  expected: Parameters<typeof expectEnded>[2],
  change: (back: Record<string, string>) => Record<string, string>,
  afterStart = HUB
) => {
  const seen = browser();
  const { close, run } = open(
    makeWorld({
      ...CONFIGURED,
      public_address: HUB,
      next_public_url: afterStart,
    })
  );
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* ends() {
      yield* services.set(tasks.id, tasks);
      const started = yield* signInHereLive.handler({
        account: "work",
        service: tasks.id,
      });
      assert.equal(started.outcome, "opened");
      yield* expectWaiting(started.attempt, tasks.id);
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const back = change(provider.consent(asked.url));
      assert.notEqual(started.attempt, back.state);
      const page = yield* cameBack(back, "tab-1").pipe(
        Effect.provideService(PublicUrl, {
          get: Effect.succeed(afterStart),
          tailnet: Effect.succeed(""),
        })
      );
      const account = yield* work;
      const result = yield* expectEnded(started.attempt, tasks.id, expected);
      if (result.state === "failed") {
        assert.ok(!result.reason.text.includes(HUB));
        assert.ok(!result.reason.text.includes(PLANTED));
      }
      yield* waitFor(
        "the sign-in's tab to close",
        () => seen.stopped.length > 0,
        {
          within: "5 seconds",
        }
      );
      return { account, page };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return { ...exit.value, seen };
};

test("a redirect mismatch shows the active callback and none of the provider's words", async () => {
  const { account, page, seen } = await endsWith(
    {
      key: "sign-in.redirect-mismatch",
      redirect_uri: `${HUB}/connect/callback`,
    },
    ({ state }) => ({
      error: "redirect_uri_mismatch",
      error_description: PLANTED,
      state: state ?? "",
    })
  );
  assert.equal(page.status_code, 400);
  assert.equal(account, undefined);
  assert.equal(seen.ended[0]?.redirect_mismatch, true);
  assert.match(page.body, /This sign-in sent/u);
  assert.ok(page.body.includes(`${HUB}/connect/callback`));
  assert.ok(!JSON.stringify([page, seen.ended]).includes(PLANTED));
});

test("a mismatch after a switch names only the callback sent before the switch", async () => {
  const { page } = await endsWith(
    {
      key: "sign-in.redirect-mismatch",
      redirect_uri: `${HUB}/connect/callback`,
    },
    ({ state }) => ({ error: "redirect_uri_mismatch", state: state ?? "" }),
    "https://new.example.com"
  );
  assert.ok(!page.body.includes("https://new.example.com/connect/callback"));
  assert.ok(page.body.includes(`${HUB}/connect/callback`));
});

test("only a validated error code can trigger the redirect instructions", async () => {
  const { page } = await endsWith(
    { key: "sign-in.not-completed" },
    ({ state }) => ({
      error: "invalid_request",
      error_description: "redirect_uri_mismatch",
      state: state ?? "",
    })
  );
  assert.equal(page.status_code, 400);
  assert.ok(!page.body.includes(`${HUB}/connect/callback`));
  assert.doesNotMatch(page.body, /redirect_uri_mismatch/u);
});

test("a sign-in here the person declines tells the page it ended, declined, and closes its tab", async () => {
  const { account, page, seen } = await endsWith(
    { key: "sign-in.declined" },
    ({ state }) => ({
      error: "access_denied",
      state: state ?? "",
    })
  );
  assert.equal(page.status_code, 400);
  assert.equal(account, undefined);
  assert.deepEqual(seen.ended, [
    { account: "work", outcome: "declined", service: tasks.id, tab: "tab-1" },
  ]);
  assert.deepEqual(seen.stopped, ["tab-1"]);
});

test("a sign-in here that does not complete tells the page it ended, failed, and says nothing in words", async () => {
  const { page, seen } = await endsWith(
    { key: "sign-in.not-completed" },
    (back) => ({
      ...back,
      code: "not-a-code-the-service-gave",
    })
  );
  assert.equal(page.status_code, 400);
  assert.deepEqual(seen.ended, [
    {
      account: "work",
      not_completed: true,
      outcome: "failed",
      service: tasks.id,
      tab: "tab-1",
    },
  ]);
});

test("a sign-in here that connects raises no ending", async () => {
  const { account, seen } = await endsWith({ account: "work" }, (back) => back);
  assert.equal(account?.status, "connected");
  assert.deepEqual(seen.ended, []);
});

test("signing an account in again here is refused for an account that does not have it (here: none), and no tab opens", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* widens() {
      yield* services.set(tasks.id, tasks);
      return yield* Effect.exit(
        signInHereLive.handler({
          account: "work",
          again: true,
          service: tasks.id,
        })
      );
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const refused = exit.value;
  assert.ok(Exit.isFailure(refused));
  assert.ok(String(refused.cause).includes("renews only what"));
  assert.deepEqual(seen.started, []);
});

test("signing an account in again here renews what it has on, in iii's browser", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* renews() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [first] = seen.started;
      assert.ok(first !== undefined);
      yield* cameBack(provider.consent(first.url), "tab-1");
      return yield* signInHereLive.handler({
        account: "work",
        again: true,
        service: tasks.id,
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.outcome, "opened");
  assert.equal(seen.started.length, 2);
});

test("a sign-in in iii's browser carries the person's replace for a declared copy, and uses it when it finishes", async () => {
  const seen = browser();
  const slack: OAuthService = {
    ...tasks,
    auth: { ...tasks.auth, client: { type: "operator" } },
    deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
    id: "slack",
    name: "Slack",
  };
  const world = makeWorld(CONFIGURED);
  world.secrets.set("SLACK_WORK_USER_TOKEN", "someone-elses-token");
  const { close, run } = open(world);
  provider.person = { email: "lu@example.com", id: "u-lu" };
  const exit = await run(
    Effect.gen(function* replaced() {
      yield* operatorClients.set("slack", {
        client_id: "slack-app",
        signs_in_at: signsInAt(slack.auth),
      });
      yield* registerDeclared;
      // The person's yes on the row: a consent for this account's copy.
      const { consent } = yield* replaceConsentLive.handler({
        account: "work",
        service: "slack",
      });
      yield* signInHereLive.handler({
        account: "work",
        replace: consent,
        service: "slack",
      });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      return yield* cameBack(provider.consent(asked.url), "tab-1");
    }).pipe(
      Effect.provide(browserAs(seen)),
      Effect.provideService(Declared, {
        entries: judge([{ description: slack, owner: "slack" }], true),
        file: "read",
        loopback: true,
        outcomes: new Map(),
        suiteRefused: new Map(),
        workerRefused: new Set<string>(),
      })
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.notEqual(
    world.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-token"
  );
  assert.deepEqual(world.readersOf.get("SLACK_WORK_USER_TOKEN"), ["slack"]);
});
