import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  CallFailed,
  call,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { onRouterReady, refreshModels } from "../src/contracts.ts";
import { edgeLayer } from "../src/edge/client.ts";
import { routerLink, routerReconcile, routerRegister } from "../src/router.ts";
import { settings } from "../src/settings.ts";
import { voicesLayer } from "../src/voices.ts";
import { fakeEdge } from "./fake-edge.ts";
import type { FakeEdge } from "./fake-edge.ts";

const SETTINGS = {
  attempts: 1,
  fallbackVoice: "en-US-EmmaMultilingualNeural",
  languageVoices: {},
  mp3Bitrate: 48 as const,
  silenceSeconds: 5,
  voiceListHours: 24,
};

const isToken = Schema.is(Schema.NonEmptyString);
const SLOT = { key: "registration_token", scope: "provider-edge" };

// Like llm-router, issue a token if the first declaration omits it, then insist on it.
const router = () => {
  const state = memoryState();
  const stored = () => state(stateGet.id, SLOT)?.value;
  const atRegistration: unknown[] = [];
  const reconcileAttempts: number[] = [];
  let binding: string | undefined;
  const declared: (typeof routerRegister.input.Type)[] = [];
  const reconciled: (typeof routerReconcile.input.Type)[] = [];
  const observed: unknown[] = [];
  const standIns = serve(
    implement(routerRegister, (payload) =>
      Effect.gen(function* register() {
        declared.push(payload);
        atRegistration.push(stored());
        if (binding !== undefined && payload.token !== binding) {
          return yield* Effect.die(new Error("RegistrationRejected"));
        }
        binding = payload.token ?? "issued-by-router";
        return { id: payload.id, ok: true, registration_token: binding };
      })
    ),
    implement(routerReconcile, (payload) =>
      Effect.gen(function* reconcile() {
        reconcileAttempts.push(declared.length);
        if (binding === undefined || payload.token !== binding) {
          return yield* Effect.die(new Error("RegistrationRejected"));
        }
        reconciled.push(payload);
        return { count: 1 };
      })
    )
  );
  return {
    atRegistration,
    declared,
    observed,
    reconcileAttempts,
    reconciled,
    standIns,
    state,
    stored,
  };
};

type Router = ReturnType<typeof router>;
type Intercept = NonNullable<TestLayerOptions["intercept"]>;

const withLink = async <A, E>(
  use: (seen: Router, fake: FakeEdge) => Effect.Effect<A, E, IIIWorker>,
  {
    seen = router(),
    listAnswers = [],
    ...options
  }: Pick<TestLayerOptions, "intercept"> & {
    readonly seen?: Router;
    readonly listAnswers?: readonly number[];
  } = {}
) =>
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* linked() {
        const fake = yield* fakeEdge;
        fake.listAnswers.push(...listAnswers);
        const edge = voicesLayer.pipe(
          Layer.provideMerge(edgeLayer),
          Layer.provide(fake.layer),
          Layer.provide(FetchHttpClient.layer)
        );
        const worker = Layer.mergeAll(routerLink, seen.standIns).pipe(
          Layer.provide(edge),
          Layer.provide(settings.of(SETTINGS)),
          Layer.provideMerge(
            testLayer({
              ...options,
              name: "provider-edge",
              state: seen.state,
              onObserve: (made) => {
                seen.observed.push(made);
              },
            })
          )
        );
        return yield* use(seen, fake).pipe(Effect.provide(worker));
      })
    )
  );

test("declares itself to the router as a keyless speech provider that lists voices, then its languages", async () => {
  const seen = await withLink((link) =>
    waitFor("the languages reconciled", () => link.reconciled.length > 0).pipe(
      Effect.as(link)
    )
  );
  const [first] = seen.declared;
  assert.equal(first?.id, "edge");
  assert.equal(first?.credential_optional, true);
  assert.equal(first?.supports_voice_listing, true);
  assert.equal(first?.supports_model_listing, true);
  assert.equal(first?.worker_id, "provider-edge");
  assert.ok(isToken(first?.token));
  assert.ok(first.token === seen.atRegistration[0]);
  const [models] = seen.reconciled[0]?.models ?? [];
  assert.equal(models?.id, "edge");
  assert.equal(models?.speech.modality, "tts");
  assert.deepEqual(models?.speech.languages, ["de", "en"]);
  assert.ok(seen.reconciled[0]?.token === first.token);
  assert.deepEqual(seen.observed, [
    {
      options: {},
      source: { capture: ["output"], function_id: "router::on-ready" },
      target: onRouterReady.id,
    },
  ]);
});

test("declares again, with the kept token, each time the router says it is ready", async () => {
  const seen = await withLink((link) =>
    Effect.gen(function* again() {
      yield* waitFor("the first declaration", () => link.reconciled.length > 0);
      const answer = yield* call(onRouterReady, {});
      assert.deepEqual(answer, { ok: true });
      yield* waitFor(
        "the second declaration",
        () => link.declared.length > 1 && link.reconciled.length > 1
      );
      return link;
    })
  );
  assert.ok(seen.declared[1]?.token === seen.declared[0]?.token);
});

const timeout = (functionId: string) =>
  Effect.fail(
    new CallFailed({ code: "TIMEOUT", functionId, message: "no reply" })
  );

const loseFirstReply =
  (seen: Router): Intercept =>
  ({ functionId }, proceed) =>
    functionId === routerRegister.id && seen.declared.length === 0
      ? proceed.pipe(Effect.andThen(timeout(functionId)))
      : proceed;

const afterRetry = (seen: Router) =>
  Effect.gen(function* retry() {
    yield* waitFor("a second declaration", () => seen.declared.length > 1);
    const first = seen.declared[0]?.token;
    assert.ok(isToken(first) && first === seen.atRegistration[0]);
    assert.ok(seen.declared[1]?.token === first);
    yield* waitFor("languages after retry", () => seen.reconciled.length > 0);
    assert.ok(seen.reconciled[0]?.token === first);
  });

test("retries with the same token when the router committed but its reply was lost", async () => {
  const seen = router();
  await withLink(afterRetry, { seen, intercept: loseFirstReply(seen) });
});

test("a restart after a lost registration reply keeps the binding", async () => {
  const seen = router();
  await withLink(
    () => waitFor("the router committed", () => seen.declared.length > 0),
    { seen, intercept: loseFirstReply(seen) }
  );
  await withLink(afterRetry, { seen });
});

test("two starts share the winner before either registration returns", async () => {
  const seen = router();
  let waiting = 0;
  const intercept: Intercept = ({ functionId }, proceed) => {
    if (functionId !== stateGet.id && functionId !== stateSwap.id) {
      return proceed;
    }
    // Both see their first state result before either can register.
    return proceed.pipe(
      Effect.tap(() => {
        waiting += 1;
        return waitFor("both workers in state", () => waiting >= 2);
      })
    );
  };
  const both = Effect.gen(function* bothStarts() {
    yield* waitFor("both declarations", () => seen.declared.length >= 2);
    const held = seen.stored();
    assert.ok(
      isToken(held) && seen.declared.every(({ token }) => token === held)
    );
    yield* waitFor("both reconciliations", () => seen.reconciled.length >= 2);
  });
  const start = async () => {
    await withLink(() => both, { seen, intercept });
  };
  await Promise.all([start(), start()]);
});

test.each([
  { id: "other", ok: true, registration_token: "kept" },
  { id: "edge", ok: false, registration_token: "kept" },
  { id: "edge", ok: true, registration_token: "different" },
])(
  "keeps the stored token and retries a mismatched reply %# before reconciling",
  async (reply) => {
    const seen = router();
    seen.state(stateSet.id, { ...SLOT, value: "kept" });
    await withLink(
      () => waitFor("reconciliation", () => seen.reconcileAttempts.length > 0),
      {
        seen,
        intercept: ({ functionId }, proceed) =>
          functionId === routerRegister.id && seen.declared.length === 0
            ? proceed.pipe(Effect.as(reply))
            : proceed,
      }
    );
    assert.ok(seen.stored() === "kept");
    assert.deepEqual(seen.reconcileAttempts, [2]);
    assert.ok(seen.declared.every(({ token }) => token === "kept"));
    assert.ok(seen.reconciled[0]?.token === "kept");
  }
);

test.each(["", { invalid: true }])(
  "leaves a malformed slot %# alone and retries until repaired",
  async (value) => {
    const seen = router();
    seen.state(stateSet.id, { ...SLOT, value });
    let attempts = 0;
    await withLink(
      () =>
        Effect.gen(function* repair() {
          yield* waitFor(
            "another claim or a declaration",
            () => attempts > 1 || seen.declared.length > 0
          );
          assert.equal(seen.declared.length, 0);
          assert.deepEqual(seen.stored(), value);
          assert.deepEqual(yield* call(refreshModels, {}), {
            count: 0,
            ok: false,
          });
          assert.equal(seen.reconcileAttempts.length, 0);
          seen.state(stateSet.id, { ...SLOT, value: "repaired" });
          yield* waitFor(
            "languages after repair",
            () => seen.reconciled.length > 0
          );
          assert.ok(seen.declared[0]?.token === "repaired");
        }),
      {
        seen,
        intercept: ({ functionId }, proceed) => {
          if (functionId === stateSwap.id) {
            attempts += 1;
          }
          return proceed;
        },
      }
    );
  }
);

test("waits for state to return before contacting the router", async () => {
  let attempts = 0;
  const seen = await withLink(
    (link) =>
      waitFor("the first declaration", () => link.declared.length > 0).pipe(
        Effect.as(link)
      ),
    {
      intercept: ({ functionId }, proceed) => {
        if (functionId === stateGet.id || functionId === stateSwap.id) {
          attempts += 1;
          if (attempts === 1) {
            return timeout(functionId);
          }
        }
        return proceed;
      },
    }
  );
  assert.ok(attempts >= 2);
  assert.ok(
    isToken(seen.atRegistration[0]) &&
      seen.atRegistration[0] === seen.declared[0]?.token
  );
});

test("refresh_models reads the voice list again and reconciles, with the last list when Edge fails", async () => {
  const seen = await withLink((link, fake) =>
    Effect.gen(function* refresh() {
      yield* waitFor("the first declaration", () => link.reconciled.length > 0);
      const before = fake.listRequests();
      assert.deepEqual(yield* call(refreshModels, {}), { count: 1, ok: true });
      assert.equal(fake.listRequests(), before + 1);
      // Edge's list fails twice (the read and its one retry): the last list still answers.
      fake.listAnswers.push(503, 503);
      assert.deepEqual(yield* call(refreshModels, {}), { count: 1, ok: true });
      assert.equal(fake.listRequests(), before + 3);
      return link;
    })
  );
  const last = seen.reconciled.at(-1)?.models[0]?.speech.languages;
  assert.deepEqual(last, ["de", "en"]);
});

test("a router that starts again is declared to with the languages already known", async () => {
  const seen = await withLink((link) =>
    Effect.gen(function* again() {
      yield* waitFor("the first round", () => link.reconciled.length > 0);
      yield* call(onRouterReady, {});
      yield* waitFor("the second declaration", () => link.declared.length > 1);
      return link;
    })
  );
  assert.deepEqual(seen.declared[0]?.models[0]?.speech.languages, []);
  assert.deepEqual(seen.declared[1]?.models[0]?.speech.languages, ["de", "en"]);
});

test("a ready event right after a round without Edge's list is served at once, not after the wait", async () => {
  const seen = await withLink(
    (link, fake) =>
      Effect.gen(function* failedRound() {
        yield* waitFor("the first declaration", () => link.declared.length > 0);
        yield* waitFor("the failed list reads", () => fake.listRequests() >= 2);
        yield* call(onRouterReady, {});
        yield* waitFor(
          "the declaration the ready event asked for",
          () => link.declared.length > 1
        );
        return link;
      }),
    { listAnswers: [503, 503] }
  );
  assert.ok(seen.declared.length >= 2);
});
