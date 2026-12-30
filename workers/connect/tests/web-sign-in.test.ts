// A web account's sign-in from the Connections page: connect keeps the account waiting, has the
// worker that keeps web sessions open a tab in iii's Browser app, takes the account back when that
// cannot start, says why a sign-in cannot start in its own words, and passes Continue on. Nothing
// web-sessions writes in words (its `how`, its `reason`) reaches an answer or a failure.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import {
  functionsList,
  tailscaleConfigurationId,
  workersList,
} from "../src/callees.ts";
import { webCanSignInFn } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { knowService } from "../src/said.ts";
import {
  webCanSignInLive,
  webContinueLive,
  webSignInLive,
} from "../src/web-sign-in.ts";
import { makeWorld, open } from "./harness.ts";

const network: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id: "network",
  name: "Network",
};

const tasks: Service = {
  api: { base_url: "https://tasks.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "tasks",
  name: "Tasks",
};

/** What web-sessions writes in words: never to be seen in anything connect answers. */
const PLANTED = "PLANTED-web-sessions-words-7f3a";

// web-sessions' own contracts, as it answers them: with its sentences, which connect never decodes.
const theirSignIn = defineFunction({
  description: "web-sessions' sign-in, as it answers.",
  id: "web-sessions::accounts::sign-in",
  input: Schema.Struct({
    account: Schema.String,
    site: Schema.String,
    opening_id: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    expires_at: Schema.optionalKey(Schema.String),
    how: Schema.String,
    state: Schema.Literals(["connected", "signing_in"]),
    tab: Schema.optionalKey(Schema.String),
  }),
});
// The keys web-sessions' own contract answers (workers/web-sessions/src/account-contracts.ts,
// canSignIn), route_state and route among them.
const theirCanSignIn = defineFunction({
  description: "web-sessions' readiness, as it answers.",
  id: "web-sessions::accounts::can-sign-in",
  input: Schema.Struct({ site: Schema.String }),
  output: Schema.Struct({
    brings: Schema.optionalKey(Schema.Array(Schema.String)),
    brings_line: Schema.optionalKey(
      Schema.Struct({ host: Schema.String, name: Schema.String })
    ),
    reason: Schema.optionalKey(Schema.String),
    ready: Schema.Boolean,
    route: Schema.optionalKey(Schema.String),
    route_state: Schema.optionalKey(Schema.String),
    why: Schema.optionalKey(Schema.String),
  }),
});
const theirContinue = defineFunction({
  description: "web-sessions' Continue, as it answers.",
  id: "web-sessions::accounts::continue",
  input: Schema.Struct({ account: Schema.String, site: Schema.String }),
  output: Schema.Struct({ continued: Schema.Boolean }),
});

interface Keeper {
  readonly signIn?: "answers" | "fails";
  readonly ready?: {
    readonly brings?: readonly string[];
    readonly brings_line?: { readonly host: string; readonly name: string };
    readonly ready: boolean;
    readonly why?: string;
    readonly route_state?: string;
    readonly route?: string;
  };
  readonly canSignIn?: "answers" | "fails";
  readonly continued?: boolean | "fails";
  readonly asked?: unknown[];
}

/** web-sessions as the engine shows it, served by a worker named `host`, and what it was asked. */
const keeperAs = (
  host: string,
  {
    asked = [],
    canSignIn = "answers",
    continued = true,
    ready = { ready: true },
    signIn = "answers",
  }: Keeper = {}
): Layer.Layer<never, never, IIIWorker> =>
  serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions: [theirSignIn.id, theirCanSignIn.id, theirContinue.id].map(
          (id) => ({ function_id: id, worker_name: host })
        ),
      })
    ),
    implement(workersList, () =>
      Effect.succeed({ workers: [{ name: host, status: "connected" }] })
    ),
    implement(theirSignIn, (input) =>
      Effect.suspend(() => {
        asked.push({ signIn: input });
        return signIn === "answers"
          ? Effect.succeed({
              expires_at: "2026-12-18T10:10:00Z",
              how: PLANTED,
              state: "signing_in" as const,
              tab: "tab-1",
            })
          : Effect.die(new Error(PLANTED));
      })
    ),
    implement(theirCanSignIn, (input) =>
      Effect.suspend(() => {
        asked.push({ canSignIn: input });
        return canSignIn === "answers"
          ? Effect.succeed({ ...ready, reason: PLANTED })
          : Effect.die(new Error(PLANTED));
      })
    ),
    implement(theirContinue, (input) =>
      Effect.suspend(() => {
        asked.push({ continue: input });
        return continued === "fails"
          ? Effect.die(new Error(PLANTED))
          : Effect.succeed({ continued });
      })
    )
  );

/** Everything a run gave back, success or failure, as text: every failure's fields and message. */
const seen = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? JSON.stringify(exit.value)
    : exit.cause.reasons
        .map((reason) =>
          reason._tag === "Fail"
            ? `${JSON.stringify(reason.error)} ${String(reason.error)}`
            : String(reason)
        )
        .join("\n");

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail");
  return found.error;
};

knowService(network);
knowService(tasks);

/** Whether Network's sign-in can start, as the page asks, with web-sessions served by `keeper`. */
const ask = (keeper: string, given: Keeper) =>
  webCanSignInLive
    .handler({ service: "network" })
    .pipe(Effect.provide(keeperAs(keeper, given)));

/** Continue on Network's row for work, as the page presses it. */
const go = (given: Keeper) =>
  webContinueLive
    .handler({ account: "work", service: "network" })
    .pipe(Effect.provide(keeperAs("web-sessions", given)));

test("a web sign-in keeps the account waiting and answers the Browser app's tab, without web-sessions' words", async () => {
  const asked: unknown[] = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* signIn() {
      yield* services.set(network.id, network);
      const started = yield* webSignInLive
        .handler({ account: "work", service: "network" })
        .pipe(Effect.provide(keeperAs("web-sessions", { asked })));
      const listed = yield* listAccountsLive.handler({});
      return { listed, started };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.started, {
    attempt: exit.value.started.attempt,
    account: "work",
    expires_at: "2026-12-18T10:10:00Z",
    // This web-sessions names none: the start's own id stands for it.
    sign_in: exit.value.started.attempt,
    state: "signing_in",
    tab: "tab-1",
  });
  assert.deepEqual(asked, [
    {
      signIn: {
        account: "work",
        site: "network",
        opening_id: exit.value.started.attempt,
      },
    },
  ]);
  const [kept] = exit.value.listed.accounts;
  assert.equal(kept?.account, "work");
  assert.equal(kept?.status, "needs_sign_in");
  // The name was given: the account is the person's to call so.
  assert.equal(kept?.named, true);
  assert.ok(!seen(exit).includes(PLANTED));
});

test("a web sign-in without a name signs in the suite's first account as main", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* signIn() {
      yield* services.set(network.id, network);
      const started = yield* webSignInLive
        .handler({ service: "network" })
        .pipe(Effect.provide(keeperAs("web-sessions")));
      const { accounts } = yield* listAccountsLive.handler({});
      return { accounts, started };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.started.account, "main");
  // connect gave the name: not named.
  assert.deepEqual(
    exit.value.accounts.map((each) => [each.account, each.named]),
    [["main", false]]
  );
});

test("a web sign-in web-sessions cannot start takes the waiting account back and says so in connect's words", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* signIn() {
      yield* services.set(network.id, network);
      const down = yield* Effect.exit(
        webSignInLive
          .handler({ account: "work", service: "network" })
          .pipe(Effect.provide(keeperAs("web-sessions", { signIn: "fails" })))
      );
      const listed = yield* listAccountsLive.handler({});
      return { down, listed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failureOf(exit.value.down);
  assert.equal(refused._tag, "SignInFailed");
  assert.equal(
    refused.reason,
    "Network's sign-in could not be started: signing in to websites did not answer. Try again in a moment."
  );
  assert.deepEqual(exit.value.listed.accounts, []);
  assert.ok(!seen(exit).includes(PLANTED));
});

test("a web sign-in no keeper serves is refused in connect's words, and keeps nothing", async () => {
  const asked: unknown[] = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* signIn() {
      yield* services.set(network.id, network);
      const refused = yield* Effect.exit(
        webSignInLive
          .handler({ account: "work", service: "network" })
          .pipe(Effect.provide(keeperAs("stranger", { asked })))
      );
      const listed = yield* listAccountsLive.handler({});
      return { listed, refused };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failureOf(exit.value.refused);
  assert.equal(refused._tag, "SignInFailed");
  assert.match(refused.reason, /signing in to websites is not running/u);
  assert.deepEqual(asked, []);
  assert.deepEqual(exit.value.listed.accounts, []);
});

test("a service not signed in through a site's pages is not started as one", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* signIn() {
      yield* services.set(tasks.id, tasks);
      return yield* Effect.exit(
        webSignInLive
          .handler({ account: "work", service: "tasks" })
          .pipe(Effect.provide(keeperAs("web-sessions")))
      );
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failureOf(exit.value);
  assert.equal(refused._tag, "SignInFailed");
  assert.ok(refused._tag === "SignInFailed" && refused.kind === "not_set_up");
});

test("whether a web sign-in can start: each of web-sessions' codes in connect's words, and never its own", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* canSignIn() {
      yield* services.set(network.id, network);
      return {
        browser: yield* ask("web-sessions", {
          ready: { ready: false, why: "browser_unavailable" },
        }),
        failed: yield* ask("web-sessions", { canSignIn: "fails" }),
        noKeeper: yield* ask("stranger", {}),
        ready: yield* ask("web-sessions", {}),
        route: yield* ask("web-sessions", {
          ready: { ready: false, why: "route_unavailable" },
        }),
        site: yield* ask("web-sessions", {
          ready: { ready: false, why: "unknown_site" },
        }),
        strange: yield* ask("web-sessions", {
          ready: { ready: false, why: PLANTED },
        }),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, {
    browser: {
      ready: false,
      reason:
        "iii's browser is not answering, so the sign-in page cannot open. Nothing for you to do; this comes back once the browser runs.",
      why: "browser_unavailable",
    },
    failed: {
      ready: false,
      reason:
        "Signing in to websites did not answer just now. Try again in a moment.",
      why: "not_answered",
    },
    noKeeper: {
      ready: false,
      reason:
        "Signing in to websites is not running on this machine. Nothing for you to do; this comes back once it runs.",
      why: "no_keeper",
    },
    ready: { ready: true },
    route: {
      ready: false,
      reason:
        "This site goes out through an exit node, and the server's connection to it isn't up.",
      why: "route_unavailable",
    },
    site: {
      ready: false,
      reason:
        "This site's worker is not running on this machine, so its sign-in is not set up here.",
      why: "unknown_site",
    },
    strange: {
      ready: false,
      reason: "This sign-in cannot start right now. Try again in a moment.",
      why: "other",
    },
  });
  assert.ok(!seen(exit).includes(PLANTED));
});

/** Whether Network's sign-in can start while web-sessions says its route `route` is not up for `state`. */
const routeAs = (state: string, route: string) =>
  ask("web-sessions", {
    ready: {
      ready: false,
      route,
      route_state: state,
      why: "route_unavailable",
    },
  });

test("a route that is not up: why as connect's code, and the route's name only when it is a plain word", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* canSignIn() {
      yield* services.set(network.id, network);
      return {
        down: yield* routeAs("down", "home"),
        // An unfamiliar state stays distinct from down. A name that is no plain word is left out.
        later: yield* routeAs("probe_failed", `home.${PLANTED}`),
        offline: yield* routeAs("exit_offline", "home"),
        // With another why, a route state means nothing.
        other: yield* ask("web-sessions", {
          ready: {
            ready: false,
            route: "home",
            route_state: "down",
            why: "unknown_site",
          },
        }),
        starting: yield* routeAs("starting", "home"),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    down: {
      ready: false,
      reason:
        "This site goes out through an exit node, and the server's connection to it isn't up. The Tailscale setup steps say what's missing.",
      route: "home",
      route_state: "down",
      why: "route_unavailable",
    },
    later: {
      ready: false,
      reason:
        "This site can't sign in through its exit node right now. Try again in a moment.",
      route_state: "unknown",
      why: "route_unavailable",
    },
    offline: {
      ready: false,
      reason:
        "The exit node this site goes out through is offline. This comes back when it does.",
      route: "home",
      route_state: "exit_offline",
      why: "route_unavailable",
    },
    other: {
      ready: false,
      reason:
        "This site's worker is not running on this machine, so its sign-in is not set up here.",
      why: "unknown_site",
    },
    starting: {
      ready: false,
      reason:
        "The connection to the exit node this site goes out through is starting. Try again in a moment.",
      route: "home",
      route_state: "starting",
      why: "route_unavailable",
    },
  });
  assert.ok(!seen(exit).includes(PLANTED));
});

test("a site that takes the sign-in of the person's own browser: its hosts, and the line that holds it", async () => {
  const brings = ["www.example.com", "login.example.com"];
  const line = { host: "login.example.com", name: "access-token" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* canSignIn() {
      yield* services.set(network.id, network);
      return {
        any: yield* ask("web-sessions", { ready: { brings, ready: true } }),
        one: yield* ask("web-sessions", {
          ready: { brings, brings_line: line, ready: true },
        }),
        // Another site's request, and words in place of a name: the first line, as where none is said.
        elsewhere: yield* ask("web-sessions", {
          ready: {
            brings,
            brings_line: { ...line, host: "login.example.org" },
            ready: true,
          },
        }),
        words: yield* ask("web-sessions", {
          ready: {
            brings,
            brings_line: { ...line, name: "access token" },
            ready: true,
          },
        }),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { any, elsewhere, one, words } = exit.value;
  for (const answer of [any, elsewhere, words]) {
    assert.deepEqual(answer.own_hosts, brings);
    assert.equal("own_line" in answer, false);
  }
  assert.deepEqual(one.own_hosts, brings);
  assert.deepEqual(one.own_line, line);
});

test("an unfamiliar state keeps the route and the page, with one settings read per minute", async ({
  onTestFinished,
}) => {
  const asked: unknown[] = [];
  const { close, run } = open(
    makeWorld({}, ({ functionId, payload }, proceed) => {
      if (functionId !== "tailscale::configuration-id") {
        return proceed;
      }
      asked.push(payload);
      return Effect.succeed({ id: `settings-${asked.length}` });
    })
  );
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* readRows() {
      yield* services.set(network.id, network);
      yield* ask("web-sessions", {});
      assert.equal(asked.length, 0);
      const first = yield* routeAs("probe_failed", "home");
      yield* TestClock.adjust("59 seconds");
      const second = yield* routeAs("starting", "office");
      yield* TestClock.adjust("1 second");
      const fresh = yield* routeAs("down", "home");
      return { first, second, fresh };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, second, fresh } = exit.value;
  assert.deepEqual(Schema.decodeUnknownSync(webCanSignInFn.output)(first), {
    ready: false,
    reason:
      "This site can't sign in through its exit node right now. Try again in a moment.",
    route: "home",
    route_state: "unknown",
    tailscale: { configuration_id: "settings-1", page: true },
    why: "route_unavailable",
  });
  assert.equal(second.route, "office");
  assert.equal(second.route_state, "starting");
  assert.deepEqual(second.tailscale, first.tailscale);
  assert.deepEqual(fresh.tailscale, {
    configuration_id: "settings-2",
    page: true,
  });
  assert.deepEqual(asked, [{}, {}]);
});

test("missing, failed and malformed settings reads leave the row intact and allow a later read", async ({
  onTestFinished,
}) => {
  const replies = [
    // Let the engine report the unregistered function.
    undefined,
    Effect.fail(
      new CallFailed({
        code: "invocation_failed",
        functionId: tailscaleConfigurationId.id,
        message: PLANTED,
      })
    ),
    Effect.succeed({ id: 42 }),
    Effect.succeed({ id: " " }),
    Effect.succeed({ id: "default-tailscale" }),
  ];
  const { close, run } = open(
    makeWorld({}, ({ functionId }, proceed) =>
      functionId === tailscaleConfigurationId.id
        ? (replies.shift() ?? proceed)
        : proceed
    )
  );
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* readRows() {
      yield* services.set(network.id, network);
      return yield* Effect.replicateEffect(
        routeAs("starting", "home"),
        replies.length
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const row = {
    ready: false,
    reason:
      "The connection to the exit node this site goes out through is starting. Try again in a moment.",
    route: "home",
    route_state: "starting",
    why: "route_unavailable",
  };
  assert.deepEqual(exit.value, [
    row,
    row,
    row,
    row,
    {
      ...row,
      tailscale: { configuration_id: "default-tailscale", page: true },
    },
  ]);
});

test("a settings read that takes more than a second leaves the route without a page", async ({
  onTestFinished,
}) => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* slowSettings() {
      yield* services.set(network.id, network);
      const asked = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const slow = implement(tailscaleConfigurationId, () =>
        Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as({ id: "too-late" })
        )
      );
      return yield* Effect.gen(function* readRow() {
        const pending = yield* Effect.forkChild(routeAs("down", "home"));
        yield* Deferred.await(asked);
        yield* TestClock.adjust("1 second");
        yield* Deferred.succeed(release, undefined);
        return yield* Fiber.join(pending);
      }).pipe(
        // Advance the caller's deadline without freezing the stand-in's shutdown clock.
        Effect.provide(Layer.merge(TestClock.layer(), serve(slow)))
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.route, "home");
  assert.equal(exit.value.route_state, "down");
  assert.ok(!("tailscale" in exit.value));
});

test("Continue on the row is passed to web-sessions, which says whether a sign-in was waiting", async () => {
  const asked: unknown[] = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* continueIt() {
      yield* services.set(network.id, network);
      return {
        failed: yield* Effect.exit(go({ continued: "fails" })),
        no: yield* go({ continued: false }),
        yes: yield* go({ asked, continued: true }),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.yes, { continued: true });
  assert.deepEqual(exit.value.no, { continued: false });
  assert.deepEqual(asked, [{ continue: { account: "work", site: "network" } }]);
  const refused = failureOf(exit.value.failed);
  assert.ok(refused._tag === "SignInFailed");
  assert.equal(
    refused.reason,
    "Network's sign-in could not go on: signing in to websites did not answer. Try again in a moment."
  );
  assert.ok(!seen(exit).includes(PLANTED));
});
