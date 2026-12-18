// A sign-in in iii's browser from the Connections page: connect starts the sign-in itself and opens
// the consent page in a tab allowed back to connect's own path only, for exactly as long as the
// sign-in lives; the page gets the tab and nothing of the sign-in; the callback finishes it and the
// tab closes; a tab the browser will not open leaves nothing behind and says why in connect's words.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { CurrentInvocation, implement, serve, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import {
  browserStart,
  browserStop,
  functionsList,
  workersList,
} from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { callbackPageLive } from "../src/routes.ts";
import { knowService } from "../src/said.ts";
import { canSignInHereLive, signInHereLive } from "../src/sign-in-here.ts";
import { makeWorld, open, PUBLIC_URL } from "./harness.ts";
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

/** What the browser's operator listed for connect: its own path on the hub, nothing wider. */
const LISTED = `${PUBLIC_URL}/connect/`;

/** What the browser writes in words: never to be seen in anything connect answers. */
const PLANTED = "PLANTED-browser-words-5c1e";

interface Browser {
  /** answers: opens the tab; refuses: fails the call, as for an `allow` not listed; errs: opens and reports an error. */
  readonly start?: "answers" | "refuses" | "errs";
  readonly running?: boolean;
  readonly started: (typeof browserStart.input.Type)[];
  readonly stopped: string[];
}

const browser = (given: Partial<Browser> = {}): Browser => ({
  running: true,
  start: "answers",
  started: [],
  stopped: [],
  ...given,
});

/** iii's browser as the engine shows it, served by the worker named browser. */
const browserAs = (seen: Browser): Layer.Layer<never, never, IIIWorker> =>
  serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions:
          seen.running === true
            ? [browserStart.id, browserStop.id].map((id) => ({
                function_id: id,
                worker_name: "browser",
              }))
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
    implement(browserStart, (input) =>
      Effect.suspend(() => {
        seen.started.push(input);
        if (seen.start === "refuses") {
          return Effect.die(new Error(PLANTED));
        }
        return Effect.succeed(
          seen.start === "errs"
            ? { error: PLANTED, session_id: "tab-err" }
            : { session_id: "tab-1" }
        );
      })
    ),
    implement(browserStop, (input) =>
      Effect.sync(() => {
        seen.stopped.push(input.session_id);
        return { ok: true };
      })
    )
  );

/** The callback page as the http worker calls it, with what the consent page sent back. */
const cameBack = (params: Record<string, string>) =>
  callbackPageLive.handler({ headers: {}, query_params: params }).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker: "http" },
      functionId: "connect::pages::callback",
      invocationId: "test",
      within: undefined,
    })
  );

test("the consent page opens in iii's browser, allowed back to connect's path only, for the sign-in's lifetime", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* opens() {
      yield* services.set(tasks.id, tasks);
      return yield* signInHereLive
        .handler({ account: "work", service: tasks.id })
        .pipe(Effect.provide(browserAs(seen)));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const answer = exit.value;
  assert.equal(answer.state, "opened");
  assert.ok(answer.state === "opened");
  assert.deepEqual(Object.keys(answer).toSorted(), [
    "account",
    "expires_at",
    "state",
    "tab",
  ]);
  assert.equal(answer.tab, "tab-1");
  assert.equal(answer.account, "work");
  const [asked] = seen.started;
  assert.ok(asked !== undefined);
  assert.deepEqual(asked.allow, [LISTED]);
  // The person's own profile unless they asked for a private tab.
  assert.equal(asked.incognito, false);
  const consent = new URL(asked.url);
  assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
  assert.equal(
    consent.searchParams.get("redirect_uri"),
    `${PUBLIC_URL}/connect/callback`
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
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* opens() {
      yield* services.set(tasks.id, tasks);
      return yield* signInHereLive
        .handler({ account: "other", private: true, service: tasks.id })
        .pipe(Effect.provide(browserAs(seen)));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(seen.started[0]?.incognito, true);
});

test("the callback finishes the sign-in and closes its tab", async () => {
  const seen = browser();
  const { close, run } = open(makeWorld());
  provider.person = { email: "ada@example.com", id: "u-1" };
  const exit = await run(
    Effect.gen(function* finishes() {
      yield* services.set(tasks.id, tasks);
      yield* signInHereLive.handler({ account: "work", service: tasks.id });
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      const page = yield* cameBack(provider.consent(asked.url));
      // The tab closes after the callback answered, so the browser stays served until it has.
      yield* waitFor(
        "the sign-in's tab to close",
        () => seen.stopped.length > 0,
        { within: "5 seconds" }
      );
      const listed = yield* listAccountsLive.handler({});
      return { listed, page };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [account] = exit.value.listed.accounts;
  assert.equal(account?.account, "work");
  assert.equal(account?.status, "connected");
  assert.deepEqual(seen.stopped, ["tab-1"]);
});

/** A sign-in whose tab the browser would not open, as `start` says, and its consent coming back anyway. */
const refusedBy = async (start: "refuses" | "errs") => {
  const seen = browser({ start });
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refused() {
      yield* services.set(tasks.id, tasks);
      const browsing = browserAs(seen);
      const answer = yield* signInHereLive
        .handler({ account: "work", service: tasks.id })
        .pipe(Effect.provide(browsing));
      const [asked] = seen.started;
      assert.ok(asked !== undefined);
      // The consent page was never shown: its sign-in is gone, so coming back with it is refused.
      const page = yield* cameBack(provider.consent(asked.url)).pipe(
        Effect.provide(browsing)
      );
      return { answer, page };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, page } = exit.value;
  assert.equal(answer.state, "elsewhere");
  assert.ok(answer.state === "elsewhere");
  assert.equal(answer.why, "not_allowed");
  assert.equal(JSON.stringify(answer).includes(PLANTED), false);
  assert.equal(JSON.stringify(page).includes("took too long"), true);
  return seen;
};

test("a tab the browser refuses (an allow it was not given) opens nothing, forgets the sign-in and says why in connect's words", async () => {
  const seen = await refusedBy("refuses");
  assert.deepEqual(seen.stopped, []);
});

test("a tab the browser opens with an error is closed again, and the sign-in forgotten", async () => {
  const seen = await refusedBy("errs");
  assert.deepEqual(seen.stopped, ["tab-err"]);
});

test("can-sign-in-here: ready for a consent-page sign-in with the browser running, else why", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* ready() {
      yield* services.set(tasks.id, tasks);
      yield* services.set(keyed.id, keyed);
      const running = browserAs(browser());
      const down = browserAs(browser({ running: false }));
      return {
        key: yield* canSignInHereLive
          .handler({ service: keyed.id })
          .pipe(Effect.provide(running)),
        noBrowser: yield* canSignInHereLive
          .handler({ service: tasks.id })
          .pipe(Effect.provide(down)),
        notHere: yield* signInHereLive
          .handler({ service: tasks.id })
          .pipe(Effect.provide(down)),
        ready: yield* canSignInHereLive
          .handler({ service: tasks.id })
          .pipe(Effect.provide(running)),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { key, noBrowser, notHere, ready } = exit.value;
  assert.deepEqual(ready, { ready: true });
  assert.equal(key.why, "not_oauth");
  assert.equal(noBrowser.why, "no_browser");
  assert.equal(
    noBrowser.reason,
    "iii's browser is not running, so the sign-in opens in a new tab."
  );
  assert.equal(notHere.state, "elsewhere");
});

test("a service that does not say it checks PKCE never opens in iii's browser", async () => {
  const unchecked: Service = {
    ...tasks,
    auth: { ...tasks.auth, checks_pkce: false },
    id: "unchecked",
    name: "Unchecked",
  };
  knowService(unchecked);
  const seen = browser();
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refuses() {
      yield* services.set(unchecked.id, unchecked);
      const ready = yield* canSignInHereLive.handler({ service: unchecked.id });
      const answer = yield* signInHereLive.handler({
        account: "work",
        service: unchecked.id,
      });
      return { answer, ready };
    }).pipe(Effect.provide(browserAs(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.ready.why, "no_pkce");
  assert.equal(exit.value.answer.state, "elsewhere");
  assert.deepEqual(seen.started, []);
});
