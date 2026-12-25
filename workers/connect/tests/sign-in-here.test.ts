// A sign-in in iii's browser from the Connections page: connect asks the browser before anyone
// clicks whether it would open a sign-in tab for exactly connect's path; it starts the sign-in
// itself and opens the consent page in a tab allowed back to connect's own path only, on one
// checked https address, for exactly as long as the sign-in lives; the page gets the tab and
// nothing of the sign-in; the callback is taken only from that tab, finishes the sign-in once and
// closes the tab, even when it comes before the browser answered; a tab the browser will not open
// leaves nothing behind and says why in connect's words.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  CurrentInvocation,
  eventText,
  implement,
  serve,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import { PublicUrl, services, signsInAt } from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import {
  browserCanStart,
  browserSessions,
  browserStart,
  browserStop,
  functionsList,
  workersList,
  workspaceClose,
  workspaceList,
  workspaceOpen,
} from "../src/callees.ts";
import { attemptEnded, signInEnded, signInHereFn } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import { registerDeclared, replaceConsentLive } from "../src/declared.ts";
import { listAccountsLive, removeAccountLive } from "../src/functions.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { finishedHerePage } from "../src/pages.ts";
import type { PageResponse } from "../src/pages.ts";
import { callbackPageLive } from "../src/routes.ts";
import { knowService } from "../src/said.ts";
import {
  canSignInHereLive,
  SESSION_HEADER,
  signInHereLive,
} from "../src/sign-in-here.ts";
import { StartedFrom } from "../src/sign-in-origin.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { expectEnded, expectWaiting, landed } from "./attempt-checks.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import type { Intercept, WorldOptions } from "./harness.ts";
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
  /** Held until the test lets the console answer. */
  consoleWhen: Deferred.Deferred<boolean> | undefined;
  /** It refuses the next start. */
  refusesNext: boolean;
  /** How many of the next reads of its tabs fail. */
  failsToList: number;
  /** Tabs the person closed there. */
  readonly closedByPerson: Set<string>;
  /** Tabs others opened in it. */
  readonly others: Set<string>;
  /** Its tabs were read after one was closed. */
  listedAfterStop: boolean;
  readonly asked: (typeof browserCanStart.input.Type)[];
  readonly stopped: string[];
  /** The screens iii's console shows, none for a console that does not answer. */
  readonly screens?: Set<string>;
  /** What connect raised as connect::accounts::on-sign-in-ended. */
  readonly ended: (typeof signInEnded.input.Type)[];
}

const browser = (given: Partial<Browser> = {}): Browser => ({
  asked: [],
  closedByPerson: new Set(),
  consoleWhen: undefined,
  failsToList: 0,
  listedAfterStop: false,
  refusesNext: false,
  others: new Set(),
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
const browserAs = (
  seen: Browser,
  /** Tabs connect opened in it before. */
  before: readonly string[] = []
): Layer.Layer<never, never, IIIWorker> => {
  const offered = [
    browserStart.id,
    browserStop.id,
    browserSessions.id,
    ...(seen.canStart === "absent" ? [] : [browserCanStart.id]),
  ];
  const tabsOpen = new Set(before);
  const { screens } = seen;
  const shows =
    screens === undefined
      ? Layer.empty
      : serve(
          implement(workspaceList, () =>
            Effect.sync(() => ({ tabs: [{ screens: [...screens, null] }] }))
          ),
          implement(workspaceOpen, ({ screen }) =>
            Effect.gen(function* shown() {
              if (seen.consoleWhen !== undefined) {
                yield* Deferred.await(seen.consoleWhen);
              }
              screens.add(screen);
              return { tab_id: "main" };
            })
          ),
          implement(workspaceClose, ({ screen }) =>
            Effect.sync(() => ({
              tab_ids: screens.delete(screen) ? ["main"] : [],
            }))
          )
        );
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
        const number = seen.started.push(input);
        if (seen.answerWhen !== undefined) {
          yield* Deferred.await(seen.answerWhen);
        }
        if (seen.start === "refuses" || seen.refusesNext) {
          return yield* Effect.die(new Error(PLANTED));
        }
        const tab = seen.start === "errs" ? "tab-err" : `tab-${number}`;
        tabsOpen.add(tab);
        return seen.start === "errs"
          ? { error: PLANTED, session_id: tab }
          : { session_id: tab };
      })
    ),
    implement(browserSessions, () =>
      Effect.sync(() => {
        seen.listedAfterStop ||= seen.stopped.length > 0;
        if (seen.failsToList > 0) {
          seen.failsToList -= 1;
          throw new Error(PLANTED);
        }
        const listed = [...tabsOpen].filter(
          (tab) => !seen.closedByPerson.has(tab)
        );
        const own = listed.map((tab) => ({
          host_exception: true,
          host_exception_starter: seen.starter ?? null,
          session_id: tab,
        }));
        const others = [...seen.others].map((tab) => ({ session_id: tab }));
        return { sessions: [...own, ...others] };
      })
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
  ).pipe(Layer.merge(shows));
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
        recognised: Effect.succeed("recognised" as const),
        within: undefined,
      })
    );

/** The provider's yes to the sign-in the browser was asked for as number `index`. */
const consentOf = (seen: Browser, index: number) =>
  provider.consent(seen.started[index]?.url ?? "");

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
      const again = yield* cameBack(back, "tab-1").pipe(Effect.flatMap(landed));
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

/** A service of a suite that signs in through the app of `google`, as one kept apart does. */
const part = (id: string, suite: string): OAuthService => ({
  ...tasks,
  auth: { ...tasks.auth, client: { type: "operator" }, scopes: [id] },
  id,
  name: id,
  suite: { id: suite, name: suite },
});

test("one tab goes through every page of a press, says between them what comes next, and closes after the last", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  onTestFinished(close);
  const mail = part("mail", "google");
  const sleep = part("sleep", "google-health");
  const exit = await run(
    Effect.gen(function* through() {
      yield* services.set(mail.id, mail);
      yield* services.set(sleep.id, sleep);
      yield* addClientLive.handler({
        client_id: "the-app",
        name: "The app",
        suite: "google",
      });
      const opened = yield* signInHereLive.handler({
        account: "work",
        service: mail.id,
        services: [mail.id, sleep.id],
      });
      assert.ok(opened.outcome === "opened");
      // The tab has the time of both pages.
      const lifetime = seen.started[0]?.ttl_ms ?? 0;
      assert.ok(lifetime > 15 * 60_000 && lifetime <= 20 * 60_000);
      // And so long the row waits for it.
      const waits = Date.parse(opened.expires_at) - Date.now();
      assert.ok(waits > 15 * 60_000 && waits <= 20 * 60_000);
      const first = provider.consent(seen.started[0]?.url ?? "");
      // The same answer twice at once, as a reload sends it: one finishes, the other waits.
      const [between, twice] = yield* Effect.all(
        [cameBack(first, opened.tab), cameBack(first, opened.tab)],
        { concurrency: "unbounded" }
      );
      assert.match(twice.body, /Finishing the sign-in/u);
      assert.equal(between.status_code, 302);
      const step = yield* landed(between);
      assert.match(step.body, /google is connected/u);
      assert.match(step.body, /Next: google-health\./u);
      assert.match(step.body, /asked for alone/u);
      const next = step.headers.refresh?.split("; url=")[1] ?? "";
      assert.equal(new URL(next).searchParams.get("scope"), "sleep");
      assert.deepEqual(seen.stopped, []);
      // Going back to the first callback leads to the same next page, and finishes nothing twice.
      const again = yield* cameBack(first, opened.tab);
      assert.equal(
        (yield* landed(again)).headers.refresh,
        step.headers.refresh
      );

      const second = provider.consent(next);
      const stranger = yield* cameBack(second, "another-tab");
      assert.match((yield* landed(stranger)).body, /took too long/u);
      yield* cameBack(second, opened.tab);
      yield* Effect.promise(async () => {
        await vi.waitFor(() => {
          assert.deepEqual(seen.stopped, [opened.tab]);
        });
      });
      const { accounts } = yield* listAccountsLive.handler({});
      return accounts.map(({ service }) => service).toSorted();
    }).pipe(Effect.provide(browserAs(seen)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ["google", "google-health"]);
  assert.equal(seen.started.length, 1, "one tab for all of it");
});

test("a sign-in goes on in its tab after a restart, and in no other", async () => {
  const seen = browser();
  const world = makeWorld(CONFIGURED);
  const before = open(world);
  const started = await before.run(
    Effect.gen(function* starts() {
      yield* services.set(tasks.id, tasks);
      return yield* signInHereLive.handler({
        account: "work",
        service: tasks.id,
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await before.close();
  assert.ok(Exit.isSuccess(started), String(started));
  assert.ok(started.value.outcome === "opened");
  const { tab } = started.value;
  const answer = provider.consent(seen.started[0]?.url ?? "");

  const after = open(world);
  onTestFinished(after.close);
  const exit = await after.run(
    Effect.gen(function* finishes() {
      for (const other of [undefined, "another-tab"]) {
        const page = yield* cameBack(answer, other).pipe(
          Effect.flatMap(landed)
        );
        assert.match(page.body, /took too long/u);
        assert.equal(yield* work, undefined);
      }
      yield* cameBack(answer, tab);
      yield* waitFor("its tab to close", () => seen.stopped.length > 0);
      assert.deepEqual(seen.stopped, [tab]);
      return (yield* work)?.status;
    }).pipe(Effect.provide(browserAs(seen, [tab])))
  );
  assert.deepEqual(exit, Exit.succeed("connected"));
});

test("a sign-in whose tab the browser had not named before a restart finishes from nowhere", async () => {
  const seen = browser();
  const world = makeWorld(CONFIGURED);
  const before = open(world);
  const started = await before.run(
    Effect.gen(function* starts() {
      yield* services.set(tasks.id, tasks);
      return yield* (yield* SignIns).start(tasks, "work").pipe(
        Effect.provideService(StartedFrom, {
          here: { account: "work", suite: tasks.id },
        })
      );
    })
  );
  await before.close();
  assert.ok(Exit.isSuccess(started), String(started));
  const after = open(world);
  onTestFinished(after.close);
  const exit = await after.run(
    Effect.gen(function* finishes() {
      const page = yield* cameBack(
        provider.consent(started.value.url),
        "tab-1"
      ).pipe(Effect.flatMap(landed));
      assert.match(page.body, /took too long/u);
      return yield* work;
    }).pipe(Effect.provide(browserAs(seen, ["tab-1"])))
  );
  assert.deepEqual(exit, Exit.succeed(undefined));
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
  assert.deepEqual(refused, unknown);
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
      return yield* cameBack(provider.consent(asked.url), "tab-1").pipe(
        Effect.flatMap(landed)
      );
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 400);
});

/** A sign-in whose tab the browser would not open, as `start` says, and its consent coming back anyway. */
const refusedBy = async (start: "refuses" | "errs") => {
  const screens = new Set(["chat"]);
  const seen = browser({ screens, start });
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
      const page = yield* cameBack(provider.consent(asked.url)).pipe(
        Effect.flatMap(landed)
      );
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
  // Nothing opened, so the console stays as the person has it.
  assert.deepEqual([...screens], ["chat"]);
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
      // The tab the browser opens after all closes as soon as it says so.
      yield* Deferred.succeed(answerWhen, true);
      yield* waitFor("the late tab to close", () => seen.stopped.length > 0, {
        within: "5 seconds",
      });
      assert.deepEqual(seen.stopped, ["tab-1"]);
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
  afterStart = HUB,
  /** The app somebody registered for it; none where connect registers its own. */
  app?: string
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
      if (app !== undefined) {
        yield* operatorClients.set(tasks.id, { client_id: app });
      }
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

/** The tab closes at once, so its page tells neither how the sign-in ended nor any address. */
const assertSaysNothing = (page: PageResponse) => {
  assert.deepEqual(page, finishedHerePage());
};

test("a redirect mismatch is read by its attempt, and the closing tab says nothing", async () => {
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
  assertSaysNothing(page);
  assert.equal(account, undefined);
  assert.equal(seen.ended[0]?.redirect_mismatch, true);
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
  // The attempt names the callback that was sent (checked in endsWith); the tab names none.
  assertSaysNothing(page);
});

test("a right refused to a registered app is read by its attempt, and the closing tab says nothing", async () => {
  const { account, page, seen } = await endsWith(
    { key: "sign-in.app-lacks-rights" },
    ({ state }) => ({
      error: "invalid_scope",
      error_description: PLANTED,
      state: state ?? "",
    }),
    HUB,
    "given"
  );
  assertSaysNothing(page);
  assert.equal(account, undefined);
  assert.deepEqual(seen.ended, [
    {
      account: "work",
      app_lacks_rights: true,
      outcome: "failed",
      service: tasks.id,
      tab: "tab-1",
    },
  ]);
  assert.ok(!JSON.stringify(page).includes(PLANTED));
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
  assertSaysNothing(page);
});

test("a sign-in here the person declines tells the page it ended, declined, and closes its tab", async () => {
  const { account, page, seen } = await endsWith(
    { key: "sign-in.declined" },
    ({ state }) => ({
      error: "access_denied",
      state: state ?? "",
    })
  );
  assertSaysNothing(page);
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
  assertSaysNothing(page);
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

/**
 * One sign-in in iii's browser, `before` shown in the console when it starts: what the console
 * shows once its tab closed.
 */
const screensAfter = async (
  before: readonly string[],
  change: (back: Record<string, string>) => Record<string, string> = (back) =>
    back
) => {
  const screens = new Set(before);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* signsIn() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      // The page opens the Browser panel on the tab connect answered.
      screens.add("ext:browser");
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      yield* cameBack(change(provider.consent(asked.url)), "tab-1");
      yield* waitFor(
        "the sign-in's tab to close",
        () => seen.stopped.length > 0,
        { within: "5 seconds" }
      );
      if (!before.includes("ext:browser")) {
        yield* waitFor(
          "the panel to close",
          () => !screens.has("ext:browser"),
          { within: "5 seconds" }
        );
      }
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return [...screens].toSorted();
};

test("the Browser panel a sign-in opened goes with it, and Connections is shown", async () => {
  assert.deepEqual(await screensAfter(["chat", "ext:connect-accounts"]), [
    "chat",
    "ext:connect-accounts",
  ]);
  // Also when the person closed Connections meanwhile, and when they cancel.
  assert.deepEqual(
    await screensAfter(["chat"], ({ state }) => ({
      error: "access_denied",
      state: state ?? "",
    })),
    ["chat", "ext:connect-accounts"]
  );
});

test("a Browser panel the person had open stays", async () => {
  const before = ["ext:browser", "ext:connect-accounts"];
  assert.deepEqual(await screensAfter(before), before);
});

test("a Browser panel stays while a tab opened after the sign-in began is in it", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* withAnother() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      screens.add("ext:browser");
      // Another worker's sign-in waits for the person in a tab of its own.
      seen.others.add("tab-website");
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      yield* cameBack(provider.consent(asked.url), "tab-1");
      yield* waitFor(
        "the browser's tabs to be read after the sign-in's closed",
        () => seen.stopped.length > 0 && seen.listedAfterStop,
        { within: "5 seconds" }
      );
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(screens.has("ext:browser"));
});

test("a sign-in nobody finishes leaves the console as the person has it", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld({ ...CONFIGURED, sign_in_minutes: 1 }));
  const exit = await run(
    Effect.gen(function* abandoned() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      // The person went to do something else, with the Browser panel open again.
      screens.clear();
      screens.add("chat").add("ext:browser");
      yield* TestClock.adjust("5 minutes");
    }).pipe(
      Effect.provide(Layer.provideMerge(browserAs(seen), TestClock.layer()))
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...screens], ["chat", "ext:browser"]);
});

const startFor = (account: string) =>
  signInHereLive.handler({ account, service: tasks.id });

test("a sign-in that ran out has its tab closed when the next one starts, but not while its answer may still be finishing", async () => {
  const seen = browser({ screens: new Set(["ext:connect-accounts"]) });
  const { close, run } = open(makeWorld({ ...CONFIGURED, sign_in_minutes: 1 }));
  const exit = await run(
    Effect.gen(function* again() {
      yield* services.set(tasks.id, tasks);
      yield* startFor("work");
      yield* TestClock.adjust("90 seconds");
      yield* startFor("home");
      yield* Effect.yieldNow;
      const soon = [...seen.stopped];
      yield* TestClock.adjust("60 seconds");
      yield* startFor("third");
      // Real time: the clock here is the test's.
      yield* Effect.promise(async () => {
        await vi.waitFor(() => {
          assert.ok(seen.stopped.length > 0);
        });
      });
      return soon;
    }).pipe(
      Effect.provide(Layer.provideMerge(browserAs(seen), TestClock.layer()))
    )
  );
  await close();
  assert.deepEqual(exit, Exit.succeed([]));
  assert.deepEqual(seen.stopped, ["tab-1"]);
});

/** Two sign-ins at once in one panel: the first finishes, then the second ends as `then` says. */
const twoAtOnce = async (then: "finishes" | "refused") => {
  const screens = new Set(["ext:connect-accounts"]);
  const answerWhen = Deferred.makeUnsafe<boolean>();
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* both() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      screens.add("ext:browser");
      const holding = Object.assign(seen, {
        answerWhen: then === "refused" ? answerWhen : undefined,
        refusesNext: then === "refused",
      });
      const second = yield* signInHereLive
        .handler({ account: "home", service: tasks.id })
        .pipe(Effect.forkChild);
      yield* waitFor(
        "the second to start",
        () => holding.started.length === 2,
        {
          within: "5 seconds",
        }
      );
      const [one, two] = seen.started;
      assert.ok(one !== undefined && two !== undefined);
      if (then === "finishes") {
        yield* Fiber.join(second);
      }
      provider.person = { email: "ada@example.com", id: "u-1" };
      yield* cameBack(provider.consent(one.url), "tab-1");
      yield* waitFor(
        "the first tab to close",
        () => seen.stopped.length === 1,
        {
          within: "5 seconds",
        }
      );
      // The second still needs the panel.
      assert.ok(screens.has("ext:browser"));
      if (then === "refused") {
        yield* Deferred.succeed(answerWhen, true);
        yield* Fiber.join(second);
      } else {
        provider.person = { email: "bob@example.com", id: "u-2" };
        yield* cameBack(provider.consent(two.url), "tab-2");
      }
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...screens], ["ext:connect-accounts"]);
};

test("two sign-ins share the panel: it goes with the last one", async () => {
  await twoAtOnce("finishes");
});

test("a second sign-in the browser refuses does not leave the first one's panel behind", async () => {
  await twoAtOnce("refused");
});

test("the panel closes only once the page that opens it has asked how the sign-in ended", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  let stoppedWhenAsked: readonly string[] | undefined;
  // The page is slow: it has not opened the panel when the service sends the tab back.
  const slowPage = serve(
    implement(attemptEnded, (event) =>
      Effect.gen(function* opensLate() {
        stoppedWhenAsked = [...seen.stopped];
        screens.add("ext:browser");
        yield* accountAttemptLive.handler(event);
        return event;
      })
    )
  );
  const exit = await run(
    Effect.gen(function* fast() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      yield* cameBack(provider.consent(asked.url), "tab-1");
      yield* waitFor("the tab to close", () => seen.stopped.length > 0, {
        within: "5 seconds",
      });
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(Layer.merge(browserAs(seen), slowPage)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(stoppedWhenAsked, [], "asked, and before anything closed");
});

test("a browser that does not list its tabs for a moment is asked again, and the sign-in finishes", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* hiccup() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const back = provider.consent(asked.url);
      seen.failsToList = 1;
      const first = yield* cameBack(back, "tab-1");
      assert.match(first.body, /Finishing the sign-in/u);
      assert.ok(first.headers.refresh !== undefined);
      yield* cameBack(back, "tab-1");
      return yield* work;
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.status, "connected");
});

test("a sign-in the browser refused is gone at once: no callback finishes it while the console is slow", async () => {
  const consoleWhen = Deferred.makeUnsafe<boolean>();
  const seen = browser({ screens: new Set(["ext:connect-accounts"]) });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* refusedMeanwhile() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "home", service: tasks.id });
      const [first] = seen.started;
      assert.ok(first !== undefined);
      provider.person = { email: "bob@example.com", id: "u-2" };
      seen.consoleWhen = consoleWhen;
      yield* cameBack(provider.consent(first.url), "tab-1");
      seen.refusesNext = true;
      const answer = yield* signInHereLive.handler({
        account: "work",
        service: tasks.id,
      });
      assert.equal(answer.outcome, "elsewhere");
      const [, second] = seen.started;
      assert.ok(second !== undefined);
      provider.person = { email: "ada@example.com", id: "u-1" };
      yield* cameBack(provider.consent(second.url));
      const account = yield* work;
      yield* Deferred.succeed(consoleWhen, true);
      return account;
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, undefined);
});

/** A sign-in, `meanwhile`, and another that finishes: the screens left. */
const secondAfter = async (
  meanwhile: (seen: Browser, first: string) => Effect.Effect<void, unknown>,
  finishesFirst = false
) => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* twice() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "home", service: tasks.id });
      screens.add("ext:browser");
      const [first] = seen.started;
      assert.ok(first !== undefined);
      if (finishesFirst) {
        seen.consoleWhen = Deferred.makeUnsafe<boolean>();
        provider.person = { email: "bob@example.com", id: "u-2" };
        yield* cameBack(provider.consent(first.url), "tab-1");
      }
      yield* meanwhile(seen, "tab-1");
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [, second] = seen.started;
      assert.ok(second !== undefined);
      if (seen.consoleWhen !== undefined) {
        yield* Deferred.succeed(seen.consoleWhen, true);
      }
      provider.person = { email: "ada@example.com", id: "u-1" };
      yield* cameBack(provider.consent(second.url), "tab-2");
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([...screens], ["ext:connect-accounts"]);
};

test("trying again after closing the first tab closes the panel at the end", async () => {
  await secondAfter((seen, first) =>
    Effect.sync(() => {
      seen.closedByPerson.add(first);
    })
  );
});

test("a sign-in started while the last one's panel is still closing closes it at the end", async () => {
  await secondAfter(() => Effect.void, true);
});

test("a new sign-in for the same account takes the place of the one left unfinished, and the panel closes after it", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* again() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler({ ...input, account: "home" });
      screens.add("ext:browser");
      const earlier = yield* signInHereLive.handler(input);
      assert.ok(earlier.outcome === "opened");
      // Refused by the browser, a new one leaves the earlier one as it is.
      seen.refusesNext = true;
      yield* signInHereLive.handler(input);
      assert.deepEqual(seen.stopped, []);
      seen.refusesNext = false;
      screens.delete("ext:connect-accounts");
      yield* signInHereLive.handler(input);
      yield* waitFor(
        "the earlier tab to close",
        () => seen.stopped.length > 0,
        {
          within: "5 seconds",
        }
      );
      // Another console's row that waited for it hears what became of it.
      const status = yield* accountAttemptLive.handler({
        attempt: earlier.attempt,
      });
      assert.ok(status.state === "failed", JSON.stringify(status));
      assert.equal(status.reason.key, "sign-in.replaced");
      // Its own tab alone, not the other account's, and the panel stays for the new one.
      assert.deepEqual(seen.stopped, ["tab-2"]);
      assert.ok(screens.has("ext:browser"));
      const [home, first, , last] = seen.started;
      assert.ok(
        home !== undefined && first !== undefined && last !== undefined
      );
      // The earlier one is forgotten: no tab finishes it any more.
      yield* cameBack(provider.consent(first.url), "tab-2");
      yield* cameBack(provider.consent(first.url));
      assert.equal(yield* work, undefined);
      // Nor does closing it take the person away from the new one's page.
      assert.ok(!screens.has("ext:connect-accounts"));
      yield* cameBack(provider.consent(last.url), "tab-4");
      assert.equal((yield* work)?.status, "connected");
      provider.person = { email: "bob@example.com", id: "u-2" };
      yield* cameBack(provider.consent(home.url), "tab-1");
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

for (const first of ["the earlier", "the newer"] as const) {
  test(`of two starts for one account the newer stays when the browser answers ${first} first`, async () => {
    const screens = new Set<string>();
    const answers = [
      Deferred.makeUnsafe<boolean>(),
      Deferred.makeUnsafe<boolean>(),
    ] as const;
    const seen = browser({ screens });
    const { close, run } = open(makeWorld(CONFIGURED));
    provider.person = { email: "ada@example.com", id: "u-1" };
    const exit = await run(
      Effect.gen(function* overtaken() {
        yield* services.set(tasks.id, tasks);
        const input = { account: "work", service: tasks.id };
        const starting = [];
        for (const [index, answerWhen] of answers.entries()) {
          Object.assign(seen, { answerWhen });
          starting.push(
            yield* signInHereLive.handler(input).pipe(Effect.forkChild)
          );
          yield* waitFor(
            "it to ask the browser",
            () => seen.started.length === index + 1,
            { within: "5 seconds" }
          );
        }
        const order = first === "the earlier" ? [0, 1] : [1, 0];
        for (const index of order) {
          const [answerWhen, start] = [answers[index], starting[index]];
          assert.ok(answerWhen !== undefined && start !== undefined);
          yield* Deferred.succeed(answerWhen, true);
          yield* Fiber.join(start);
        }
        yield* waitFor("a tab to close", () => seen.stopped.length > 0, {
          within: "5 seconds",
        });
        assert.deepEqual(seen.stopped, ["tab-1"]);
        // The earlier one is over, for whoever follows it and for its own tab.
        const [slow] = starting;
        assert.ok(slow !== undefined);
        const older = yield* Fiber.join(slow);
        assert.ok(older.outcome === "opened");
        const status = yield* accountAttemptLive.handler({
          attempt: older.attempt,
        });
        assert.ok(status.state === "failed", JSON.stringify(status));
        assert.equal(status.reason.key, "sign-in.replaced");
        yield* cameBack(provider.consent(seen.started[0]?.url ?? ""), "tab-1");
        assert.equal(yield* work, undefined);
        // Nobody finished: the console is left as the person has it.
        assert.deepEqual([...screens], []);
        const [, newer] = seen.started;
        assert.ok(newer !== undefined);
        yield* cameBack(provider.consent(newer.url), "tab-2");
        assert.equal((yield* work)?.status, "connected");
      }).pipe(Effect.provide(browserAs(seen)))
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
  });
}

test("taking a sign-in's place leaves the person on the new one's page, though another finished before", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* afterAnother() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler({ ...input, account: "home" });
      screens.add("ext:browser");
      yield* signInHereLive.handler(input);
      const [home] = seen.started;
      assert.ok(home !== undefined);
      provider.person = { email: "bob@example.com", id: "u-2" };
      yield* cameBack(provider.consent(home.url), "tab-1");
      yield* waitFor("its panel step", () => seen.listedAfterStop, {
        within: "5 seconds",
      });
      screens.delete("ext:connect-accounts");
      yield* signInHereLive.handler(input);
      yield* waitFor("the old tab to close", () => seen.stopped.length === 2, {
        within: "5 seconds",
      });
      const last = seen.started.at(-1);
      assert.ok(last !== undefined);
      assert.deepEqual([...screens], ["ext:browser"]);
      provider.person = { email: "ada@example.com", id: "u-1" };
      yield* cameBack(provider.consent(last.url), "tab-3");
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("another service's sign-in under the same account name keeps its tab", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const other = { ...tasks, id: "notes-app", name: "Notes app" };
  const exit = await run(
    Effect.gen(function* twoServices() {
      yield* services.set(tasks.id, tasks);
      yield* services.set(other.id, other);
      yield* signInHereLive.handler({ account: "main", service: tasks.id });
      const kept = yield* signInHereLive.handler({
        account: "main",
        service: other.id,
      });
      assert.ok(kept.outcome === "opened");
      yield* signInHereLive.handler({ account: "main", service: tasks.id });
      yield* waitFor("a tab to close", () => seen.stopped.length > 0, {
        within: "5 seconds",
      });
      assert.deepEqual(seen.stopped, ["tab-1"]);
      const status = yield* accountAttemptLive.handler({
        attempt: kept.attempt,
      });
      assert.equal(status.state, "waiting");
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a sign-in started while a refused one is still leaving closes the panel at the end", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const consoleWhen = Deferred.makeUnsafe<boolean>();
  const seen = browser({ screens });
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* three() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "home", service: tasks.id });
      screens.add("ext:browser");
      const [first] = seen.started;
      assert.ok(first !== undefined);
      // The second is starting when the first finishes, so the first leaves the panel to it.
      const answerWhen = Deferred.makeUnsafe<boolean>();
      Object.assign(seen, { answerWhen, refusesNext: true });
      const second = yield* signInHereLive
        .handler({ account: "other", service: tasks.id })
        .pipe(Effect.forkChild);
      yield* waitFor("the second to start", () => seen.started.length === 2, {
        within: "5 seconds",
      });
      provider.person = { email: "bob@example.com", id: "u-2" };
      yield* cameBack(provider.consent(first.url), "tab-1");
      yield* waitFor("the first to leave", () => seen.stopped.length === 1, {
        within: "5 seconds",
      });
      yield* Effect.sleep("50 millis");
      seen.consoleWhen = consoleWhen;
      yield* Deferred.succeed(answerWhen, true);
      yield* Fiber.join(second);
      Object.assign(seen, { answerWhen: undefined, refusesNext: false });
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      yield* Deferred.succeed(consoleWhen, true);
      const third = seen.started.at(2);
      assert.ok(third !== undefined);
      provider.person = { email: "ada@example.com", id: "u-1" };
      yield* cameBack(provider.consent(third.url), "tab-3");
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** Holds back the write of the account a sign-in connects, until `release`. */
const heldSave = () => {
  const saving = Deferred.makeUnsafe<boolean>();
  const release = Deferred.makeUnsafe<boolean>();
  const intercept: Intercept = ({ functionId, payload }, proceed) =>
    functionId === stateSwap.id && inScope("connect.accounts")(payload)
      ? Deferred.succeed(saving, true).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(proceed)
        )
      : proceed;
  return { intercept, release, saving };
};

test("one being saved when a new one starts is saved, and the new one ends with it", async () => {
  const screens = new Set(["ext:connect-accounts"]);
  const seen = browser({ screens });
  const { intercept, release, saving } = heldSave();
  const { close, run } = open(makeWorld(CONFIGURED, intercept));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* duringSave() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      const older = yield* signInHereLive.handler(input);
      assert.ok(older.outcome === "opened");
      screens.add("ext:browser");
      const [first] = seen.started;
      assert.ok(first !== undefined);
      const saved = yield* cameBack(provider.consent(first.url), "tab-1").pipe(
        Effect.forkChild
      );
      yield* Deferred.await(saving);
      const newer = yield* signInHereLive.handler(input);
      assert.ok(newer.outcome === "opened");
      assert.deepEqual(seen.stopped, []);
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(saved);
      yield* waitFor("both tabs to close", () => seen.stopped.length === 2, {
        within: "5 seconds",
      });
      yield* waitFor("the panel to close", () => !screens.has("ext:browser"), {
        within: "5 seconds",
      });
      assert.equal((yield* work)?.status, "connected");
      // The newer one is forgotten: its consent finishes nothing any more.
      const late = yield* cameBack(consentOf(seen, 1));
      assert.match(late.headers.location ?? "", /outcome=expired#$/u);
      // Whoever follows either hears that the account is connected.
      for (const { attempt } of [older, newer]) {
        assert.deepEqual(yield* accountAttemptLive.handler({ attempt }), {
          account: "work",
          service: tasks.id,
          state: "done",
        });
      }
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a reload of an old answer ends no sign-in begun since its account was removed", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  onTestFinished(close);
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* reloads() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      const answer = consentOf(seen, 0);
      yield* cameBack(answer, "tab-1");
      yield* removeAccountLive.handler(input);
      const newer = yield* signInHereLive.handler(input);
      assert.ok(newer.outcome === "opened");
      yield* cameBack(answer, "tab-1");
      yield* expectWaiting(newer.attempt, tasks.id);
      yield* cameBack(consentOf(seen, 1), "tab-2");
      yield* expectEnded(newer.attempt, tasks.id, { account: "work" });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("Reconnect beside Add: each account keeps its own sign-in", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* renewals() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      yield* cameBack(consentOf(seen, 0), "tab-1");
      // Reconnect beside Add: each has an account of its own.
      const added = yield* signInHereLive.handler({
        ...input,
        account: "home",
      });
      const renewed = yield* signInHereLive.handler({ ...input, again: true });
      assert.ok(added.outcome === "opened" && renewed.outcome === "opened");
      yield* cameBack(consentOf(seen, 2), "tab-3");
      assert.equal((yield* work)?.status, "connected");
      yield* waitFor("its tab to close", () => seen.stopped.length === 2, {
        within: "5 seconds",
      });
      assert.deepEqual(seen.stopped, ["tab-1", "tab-3"]);
      yield* expectWaiting(added.attempt, tasks.id);
      provider.person = { email: "bob@example.com", id: "u-2" };
      yield* cameBack(consentOf(seen, 1), "tab-2");
      const { accounts } = yield* listAccountsLive.handler({});
      assert.deepEqual(accounts.map(({ account }) => account).toSorted(), [
        "home",
        "work",
      ]);
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("of three starts for one account only the last stays", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* three() {
      yield* services.set(tasks.id, tasks);
      for (const each of [1, 2, 3]) {
        yield* signInHereLive.handler({ account: "work", service: tasks.id });
        yield* waitFor(
          "the earlier tab to close",
          () => seen.stopped.length === each - 1,
          { within: "5 seconds" }
        );
      }
      assert.deepEqual(seen.stopped, ["tab-1", "tab-2"]);
      yield* cameBack(
        provider.consent(seen.started.at(-1)?.url ?? ""),
        "tab-3"
      );
      assert.equal((yield* work)?.status, "connected");
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a browser slower than the page waits is given up in time, the earlier sign-in stays, and the late tab closes", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const answerWhen = Deferred.makeUnsafe<boolean>();
  const exit = await run(
    Effect.gen(function* slow() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      const earlier = yield* signInHereLive.handler(input);
      assert.ok(earlier.outcome === "opened");
      Object.assign(seen, { answerWhen });
      const later = yield* signInHereLive.handler(input).pipe(Effect.forkChild);
      // The clock stands still: only turns pass until the browser is asked.
      while (seen.started.length < 2) {
        yield* Effect.yieldNow;
      }
      // The page waits 20 seconds for all of it.
      yield* TestClock.adjust("15 seconds");
      const answer = yield* Fiber.join(later);
      assert.ok(answer.outcome === "elsewhere");
      // It refused nothing: it did not say.
      assert.equal(answer.why, "unknown");
      assert.deepEqual(seen.stopped, []);
      yield* expectWaiting(earlier.attempt, tasks.id);
      yield* Deferred.succeed(answerWhen, true);
      while (seen.stopped.length === 0) {
        yield* Effect.yieldNow;
      }
      assert.deepEqual(seen.stopped, ["tab-2"]);
    }).pipe(
      Effect.provide(Layer.provideMerge(browserAs(seen), TestClock.layer()))
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a replaced sign-in's tab closes though the browser does not list its tabs at once", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* unlisted() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      seen.failsToList = 1;
      yield* signInHereLive.handler(input);
      yield* waitFor(
        "the earlier tab to close",
        () => seen.stopped.length > 0,
        {
          within: "5 seconds",
        }
      );
      assert.deepEqual(seen.stopped, ["tab-1"]);
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** What was logged while tabs were closed, after the calls they follow were answered. */
const closingSaid = (events: readonly WideEvent[]) =>
  eventText(
    events.filter(({ action }) => action === `${signInHereFn.id}#close-tab`)
  );

test("a replaced sign-in's tab that could not be found is said in the log", async () => {
  const seen = browser();
  const events: WideEvent[] = [];
  const { close, run } = open(
    makeWorld({
      ...CONFIGURED,
      onEvent: (event) => {
        events.push(event);
      },
    })
  );
  const exit = await run(
    Effect.gen(function* unseen() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      seen.failsToList = 3;
      yield* signInHereLive.handler(input);
      yield* waitFor(
        "it to be said",
        () => closingSaid(events).includes("tab was left open"),
        { within: "10 seconds" }
      );
      assert.deepEqual(seen.stopped, []);
      assert.ok(!closingSaid(events).includes(PLANTED));
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a sign-in the person declines ends no other one of its account", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const answerWhen = Deferred.makeUnsafe<boolean>();
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* declined() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      // The newer one is still opening when the person declines the earlier.
      Object.assign(seen, { answerWhen });
      const opening = yield* signInHereLive
        .handler(input)
        .pipe(Effect.forkChild);
      yield* waitFor("the newer to start", () => seen.started.length === 2, {
        within: "5 seconds",
      });
      const { state = "" } = consentOf(seen, 0);
      yield* cameBack({ error: "access_denied", state }, "tab-1");
      yield* Deferred.succeed(answerWhen, true);
      const newer = yield* Fiber.join(opening);
      assert.ok(newer.outcome === "opened");
      yield* expectWaiting(newer.attempt, tasks.id);
      yield* cameBack(consentOf(seen, 1), "tab-2");
      assert.equal((yield* work)?.status, "connected");
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a remembered tab the browser no longer lists as connect's is not closed", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld(CONFIGURED));
  const exit = await run(
    Effect.gen(function* stale() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      seen.closedByPerson.add("tab-1");
      yield* signInHereLive.handler(input);
      // The third takes the second's place, whose tab is there.
      yield* signInHereLive.handler(input);
      yield* waitFor("the second tab to close", () => seen.stopped.length > 0, {
        within: "5 seconds",
      });
      assert.deepEqual(seen.stopped, ["tab-2"]);
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a renewal started while another of its account is saved goes on, and can finish", async () => {
  const seen = browser();
  const held = heldSave();
  const renewing = { yes: false };
  const { close, run } = open(
    makeWorld(CONFIGURED, (request, proceed) =>
      renewing.yes ? held.intercept(request, proceed) : proceed
    )
  );
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* twoRenewals() {
      yield* services.set(tasks.id, tasks);
      const input = { account: "work", service: tasks.id };
      yield* signInHereLive.handler(input);
      yield* cameBack(consentOf(seen, 0), "tab-1");
      yield* signInHereLive.handler({ ...input, again: true });
      renewing.yes = true;
      const saved = yield* cameBack(consentOf(seen, 1), "tab-2").pipe(
        Effect.forkChild
      );
      yield* Deferred.await(held.saving);
      const newer = yield* signInHereLive.handler({ ...input, again: true });
      assert.ok(newer.outcome === "opened");
      yield* Deferred.succeed(held.release, true);
      yield* Fiber.join(saved);
      yield* expectWaiting(newer.attempt, tasks.id);
      yield* cameBack(consentOf(seen, 2), "tab-3");
      yield* expectEnded(newer.attempt, tasks.id, { account: "work" });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("one overtaken by a sign-in to another address of the service says so, and is not joined to it", async () => {
  const elsewhere = await startProvider();
  const portOf = (of: typeof provider) => new URL(of.service.api.base_url).port;
  const address = "http://localhost:{site}";
  const desk = {
    ...tasks,
    api: { base_url: address },
    auth: { ...tasks.auth, issuer: address },
    id: "desk",
    name: "Desk",
    site: { example: portOf(provider), kind: "label", name: "Port" },
  } as const;
  const seen = browser();
  const { intercept, release, saving } = heldSave();
  const { close, run } = open(makeWorld(CONFIGURED, intercept));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* atTwoAddresses() {
      yield* services.set(desk.id, desk);
      const input = { account: "work", service: desk.id };
      yield* signInHereLive.handler({ ...input, site: portOf(provider) });
      const saved = yield* cameBack(consentOf(seen, 0), "tab-1").pipe(
        Effect.forkChild
      );
      yield* Deferred.await(saving);
      const other = yield* signInHereLive.handler({
        ...input,
        site: portOf(elsewhere),
      });
      assert.ok(other.outcome === "opened");
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(saved);
      const status = yield* accountAttemptLive.handler({
        attempt: other.attempt,
      });
      assert.ok(status.state === "failed", JSON.stringify(status));
      assert.equal(status.reason.key, "sign-in.other-site");
      yield* waitFor("both tabs to close", () => seen.stopped.length === 2, {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("one that asked for more than the sign-in that made the account says so, and keeps nothing back", async () => {
  const seen = browser();
  const { intercept, release, saving } = heldSave();
  const { close, run } = open(makeWorld(CONFIGURED, intercept));
  provider.person = { email: "ada@example.com", id: "u-1" };
  const suite = { id: "pair", name: "Pair" };
  const lists = { ...tasks, id: "pair-lists", name: "Pair Lists", suite };
  const notes = { ...tasks, id: "pair-notes", name: "Pair Notes", suite };
  const exit = await run(
    Effect.gen(function* asksMore() {
      yield* services.set(lists.id, lists);
      yield* services.set(notes.id, notes);
      const input = { account: "work", service: lists.id };
      yield* signInHereLive.handler(input);
      const saved = yield* cameBack(consentOf(seen, 0), "tab-1").pipe(
        Effect.forkChild
      );
      yield* Deferred.await(saving);
      const more = yield* signInHereLive.handler({
        ...input,
        services: [notes.id],
      });
      assert.ok(more.outcome === "opened");
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(saved);
      const status = yield* accountAttemptLive.handler({
        attempt: more.attempt,
      });
      assert.ok(status.state === "failed", JSON.stringify(status));
      assert.equal(status.reason.key, "sign-in.overtaken");
      yield* waitFor("both tabs to close", () => seen.stopped.length === 2, {
        within: "5 seconds",
      });
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});
