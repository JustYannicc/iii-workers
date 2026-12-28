// What the Connections page asks of other workers is asked of each once, however many rows, pages
// and changes there are: one call answers every row's readiness, pages that ask together share a
// worker's answer, and what a worker needs is asked once for as long as it stays connected.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  connectionsContract,
  defineFunction,
  implement,
  serve,
  waitFor,
} from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import {
  browserCanStart,
  browserStart,
  functionsList,
  webAccountsList,
  webCanSignIn,
  workersList,
} from "../src/callees.ts";
import { listConnectionsLive } from "../src/connections-list.ts";
import type { Service } from "../src/contracts.ts";
import { SharedAnswers } from "../src/shared-answers.ts";
import { signInReadinessLive } from "../src/sign-in-readiness.ts";
import { StepUnavailable, workerSteps } from "../src/worker-steps.ts";
import { makeWorld, open } from "./harness.ts";

const HUB = "https://hub.example.com:3111";

const consent = (id: string): Service => ({
  api: { base_url: `https://${id}.example.com` },
  auth: {
    client: { type: "dynamic" },
    issuer: `https://${id}.example.com`,
    scopes: ["read"],
    type: "oauth2",
  },
  id,
  identity: { id: "id", name: "name", path: "/me" },
  name: id,
});
const website = (id: string): Service => ({
  api: { base_url: `https://${id}.example.com` },
  auth: { site: id, type: "web_session" },
  id,
  name: id,
});
const keyed: Service = {
  api: { base_url: "https://keyed.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "keyed",
  name: "Keyed",
};

interface EngineState {
  /** Held until the test lets the workers answer. */
  answer?: Deferred.Deferred<undefined> | undefined;
  /** Whether the worker answers whether a sign-in can start. */
  answers?: boolean;
  available: boolean;
  connection: string;
  ready: boolean;
  /** Whether the reader's own key works; it never answers when undefined. */
  keyWorks: boolean | undefined;
  /** Sites web-sessions never answers for. */
  silent?: ReadonlySet<string>;
}

/**
 * The engine's list. A worker checks after each connection that its functions are its own, asking
 * by `prefix`; connect's lookups give none, and only those are counted.
 */
const functionsListed = defineFunction({
  description: "Lists the functions registered with the engine.",
  id: functionsList.id,
  input: Schema.Struct({
    include_internal: Schema.optionalKey(Schema.Boolean),
    prefix: Schema.optionalKey(Schema.String),
  }),
  output: functionsList.output,
});

const readerStatus = defineFunction({
  description: "Reads what the reader's key opens.",
  error: StepUnavailable,
  id: "reader::status",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
  readOnly: true,
});

/** The workers the engine lists, and what each was asked, by function id. */
const makeEngine = () => {
  const asked: string[] = [];
  const state: EngineState = {
    available: true,
    connection: "first",
    keyWorks: true,
    ready: true,
  };
  const note = <A>(id: string, answer: () => A) =>
    Effect.gen(function* noted() {
      asked.push(id);
      if (state.answer !== undefined) {
        yield* Deferred.await(state.answer);
      }
      return answer();
    });
  const offered = [
    [browserStart.id, "browser"],
    [browserCanStart.id, "browser"],
    [webCanSignIn.id, "web-sessions"],
    [webAccountsList.id, "web-sessions"],
  ] as const;
  const listing = () => ({
    functions: offered.map(([id, worker]) => ({
      function_id: id,
      worker_name: worker,
    })),
  });
  const { available } = workerSteps("chats");
  const layer = serve(
    implement(functionsListed, ({ prefix }) =>
      prefix === undefined
        ? note(functionsList.id, listing)
        : Effect.succeed(listing())
    ),
    implement(workersList, () =>
      note(workersList.id, () => ({
        workers: ["browser", "web-sessions", "reader"].map((name) => ({
          connected_at_ms: 0,
          id: `${name}-${state.connection}`,
          name,
          status: "connected",
        })),
      }))
    ),
    implement(browserCanStart, () =>
      note(browserCanStart.id, () => ({ exception_tabs: 1, granted: true }))
    ),
    implement(webCanSignIn, ({ site }) =>
      state.silent?.has(site) === true
        ? Effect.never
        : note(`${webCanSignIn.id} ${site}`, () =>
            state.ready
              ? { ready: true }
              : { ready: false, why: "browser_unavailable" }
          )
    ),
    implement(webAccountsList, ({ site = "" }) =>
      state.silent?.has(`list ${site}`) === true
        ? Effect.never
        : note(webAccountsList.id, () => ({ accounts: [], sites: [] }))
    ),
    implement(available, ({ service }) =>
      note(`${available.id} ${service}`, () =>
        state.available
          ? { available: true as const }
          : { available: false as const, why: "Not now." }
      ).pipe(
        Effect.filterOrFail(
          () => state.answers !== false,
          () => new StepUnavailable({ reason: "Not up yet." })
        )
      )
    ),
    implement(readerStatus, () => {
      const { keyWorks } = state;
      return keyWorks === undefined
        ? Effect.sync(() => {
            asked.push(readerStatus.id);
          }).pipe(Effect.andThen(Effect.never))
        : note(readerStatus.id, () => ({})).pipe(
            Effect.filterOrFail(
              () => keyWorks,
              () => new StepUnavailable({ reason: "Not now." })
            )
          );
    }),
    implement(connectionsContract("reader"), () =>
      note("reader::connections", () => ({ needs: ["account" as const] }))
    )
  );
  return { asked, layer, state };
};

type Connect = Layer.Success<ReturnType<typeof makeWorld>["layer"]>;

/** Runs `scenario` on connect with that engine, and a clock it moves. */
const exercise = async (
  scenario: (
    engine: Omit<ReturnType<typeof makeEngine>, "layer"> & {
      /** How often each of these was asked since the last time. */
      readonly times: (...ids: readonly string[]) => readonly number[];
    }
  ) => Effect.Effect<void, unknown, Connect>
) => {
  const { asked, layer, state } = makeEngine();
  const { close, run } = open(makeWorld({ public_url: HUB }));
  onTestFinished(close);
  const times = (...ids: readonly string[]) => {
    const counts = ids.map((id) => asked.filter((each) => each === id).length);
    asked.length = 0;
    return counts;
  };
  const exit = await run(
    scenario({ asked, state, times }).pipe(
      Effect.provide(Layer.merge(layer, TestClock.layer()))
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

const CONSENTS = Array.from({ length: 40 }, (_, index) => `consent-${index}`);
const SITES = Array.from({ length: 10 }, (_, index) => `site-${index}`);

test("one call answers for 50 services, asking the browser once and each website once", async () => {
  await exercise(({ asked, times }) =>
    Effect.gen(function* everyRow() {
      for (const id of CONSENTS) {
        yield* services.set(id, consent(id));
      }
      for (const id of SITES) {
        yield* services.set(id, website(id));
      }
      yield* services.set(keyed.id, keyed);
      const { here, web } = yield* signInReadinessLive.handler({
        here: [...CONSENTS, keyed.id, "unknown"],
        web: [...SITES, keyed.id, "unknown"],
      });
      assert.deepEqual(
        here.filter(({ ready }) => ready).map(({ service }) => service),
        CONSENTS
      );
      assert.equal(
        here.find(({ service }) => service === keyed.id)?.why,
        "not_oauth"
      );
      assert.deepEqual(
        web.map(({ ready, service }) => [service, ready]),
        SITES.map((id) => [id, true])
      );
      const perSite = SITES.map((id) => `${webCanSignIn.id} ${id}`);
      assert.deepEqual(
        asked.filter((id) => perSite.includes(id)).toSorted(),
        perSite.toSorted()
      );
      const [browser = 0, functions = 0, workers = 0] = times(
        browserCanStart.id,
        functionsList.id,
        workersList.id
      );
      assert.equal(browser, 1);
      // Who serves the browser's functions and the keeper's is looked up once each, not per row.
      assert.ok(functions <= 4 && workers <= 4, `${functions}, ${workers}`);
    })
  );
});

test("pages that ask together share a worker's answer, a yes holds for a minute and a no for seconds", async () => {
  await exercise(({ state, times }) =>
    Effect.gen(function* sharing() {
      const { available, forgetRefusals } = yield* SharedAnswers;
      const row = `${workerSteps("chats").available.id} network`;
      const ask = available("chats", "network");
      const held = yield* Deferred.make<undefined>();
      state.answer = held;
      const pages = yield* Effect.forkChild(
        Effect.all([ask, ask, ask, ask], { concurrency: "unbounded" })
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(held, undefined);
      state.answer = undefined;
      const answers = yield* Fiber.join(pages);
      assert.equal(answers.length, 4);
      assert.deepEqual(times(row), [1]);
      yield* TestClock.adjust("59 seconds");
      yield* ask;
      assert.deepEqual(times(row), [0]);
      state.available = false;
      yield* TestClock.adjust("1 second");
      yield* ask;
      yield* ask;
      assert.deepEqual(times(row), [1]);
      // A worker came: what stood in the way may be there now.
      yield* forgetRefusals;
      state.available = true;
      const again = yield* ask;
      assert.ok(Option.isSome(again) && again.value.available);
      assert.deepEqual(times(row), [1]);
    })
  );
});

test("a page that goes away while a worker answers leaves the others their answer", async () => {
  await exercise(({ state, times }) =>
    Effect.gen(function* leaving() {
      const { site } = yield* SharedAnswers;
      const held = yield* Deferred.make<undefined>();
      state.answer = held;
      const gone = yield* Effect.forkChild(site("site-1"));
      yield* Effect.yieldNow;
      const stays = yield* Effect.forkChild(site("site-1"));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(gone);
      yield* Deferred.succeed(held, undefined);
      const answer = yield* Fiber.join(stays);
      assert.ok(Option.isSome(answer) && answer.value.ready);
      assert.ok((times(`${webCanSignIn.id} site-1`)[0] ?? 0) <= 2);
    })
  );
});

test("what a worker needs is asked once per connection, and again after it starts anew", async () => {
  await exercise(({ state, times }) =>
    Effect.gen(function* declarations() {
      const needs = connectionsContract("reader").id;
      const list = listConnectionsLive.handler({});
      yield* TestClock.adjust("2 minutes");
      for (let read = 0; read < 20; read += 1) {
        const { workers } = yield* list;
        assert.deepEqual(workers, [{ needs: ["account"], worker: "reader" }]);
      }
      assert.deepEqual(times(needs, workersList.id), [1, 20]);
      state.connection = "second";
      yield* list;
      yield* list;
      assert.deepEqual(times(needs), [1]);
    })
  );
});

test("a site that never answers costs its own row alone, well within what the page waits", async () => {
  await exercise(({ asked: told, state }) =>
    Effect.gen(function* silentSites() {
      for (const id of SITES) {
        yield* services.set(id, website(id));
      }
      state.silent = new Set(["site-1", "list site-2"]);
      const asked = yield* Effect.forkChild(
        signInReadinessLive.handler({ web: SITES })
      );
      // Eight sites answered both questions; the two silent ones hold one each.
      yield* waitFor(
        "the sites that answer",
        () => told.filter((id) => id === webAccountsList.id).length === 8
      );
      yield* TestClock.adjust("4 seconds");
      const { web } = yield* Fiber.join(asked);
      assert.deepEqual(
        web
          .filter(({ ready }) => !ready)
          .map(({ service, why }) => [service, why]),
        [["site-1", "not_answered"]]
      );
      assert.equal(web.length, SITES.length);
    })
  );
});

test("no answer from a worker is no yes: it is asked again after a few seconds, and once a worker comes", async () => {
  await exercise(({ state, times }) =>
    Effect.gen(function* silentWorker() {
      const { available, forgetRefusals } = yield* SharedAnswers;
      const row = `${workerSteps("chats").available.id} network`;
      const ask = available("chats", "network");
      state.answers = false;
      assert.ok(Option.isNone(yield* ask));
      yield* ask;
      assert.deepEqual(times(row), [1]);
      yield* TestClock.adjust("3 seconds");
      assert.ok(Option.isNone(yield* ask));
      assert.deepEqual(times(row), [1]);
      yield* forgetRefusals;
      state.answers = true;
      assert.ok(Option.isSome(yield* ask));
      assert.deepEqual(times(row), [1]);
    })
  );
});

test("pages share what a worker's own read says: a yes for a minute, a no for seconds", async () => {
  await exercise(({ state, times }) =>
    Effect.gen(function* ownReads() {
      const { forgetRefusals, works } = yield* SharedAnswers;
      const ask = works("reader", readerStatus.id);
      const held = yield* Deferred.make<undefined>();
      state.answer = held;
      const pages = yield* Effect.forkChild(
        Effect.all([ask, ask, ask], { concurrency: "unbounded" })
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(held, undefined);
      state.answer = undefined;
      for (const answer of yield* Fiber.join(pages)) {
        assert.deepEqual(answer, Option.some({ works: true }));
      }
      yield* TestClock.adjust("59 seconds");
      yield* ask;
      assert.deepEqual(times(readerStatus.id), [1]);
      state.keyWorks = false;
      yield* TestClock.adjust("1 second");
      const no = Option.some({
        answered: true,
        tag: Option.some("StepUnavailable"),
        works: false,
      });
      assert.deepEqual(yield* ask, no);
      yield* ask;
      assert.deepEqual(times(readerStatus.id), [1]);
      yield* TestClock.adjust("3 seconds");
      yield* ask;
      assert.deepEqual(times(readerStatus.id), [1]);
      // A worker came: what was missing may be there now.
      yield* forgetRefusals;
      state.keyWorks = true;
      assert.deepEqual(yield* ask, Option.some({ works: true }));
      assert.deepEqual(times(readerStatus.id), [1]);
    })
  );
});

test("a worker's own read that never answers is given up after four seconds, and another's is never asked", async () => {
  await exercise(({ asked, state, times }) =>
    Effect.gen(function* slowRead() {
      const { works } = yield* SharedAnswers;
      assert.ok(Option.isNone(yield* works("other", readerStatus.id)));
      assert.deepEqual(times(readerStatus.id), [0]);
      state.keyWorks = undefined;
      const slow = yield* Effect.forkChild(works("reader", readerStatus.id));
      yield* waitFor("the read to start", () =>
        asked.includes(readerStatus.id)
      );
      yield* TestClock.adjust("4 seconds");
      assert.deepEqual(
        yield* Fiber.join(slow),
        Option.some({ answered: false, tag: Option.none(), works: false })
      );
    })
  );
});
