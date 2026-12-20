import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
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

// llm-router, standing in: it answers a declaration with a token and records what it was sent.
const router = () => {
  const declared: (typeof routerRegister.input.Type)[] = [];
  const reconciled: (typeof routerReconcile.input.Type)[] = [];
  const observed: unknown[] = [];
  const standIns = serve(
    implement(routerRegister, (payload) =>
      Effect.sync(() => {
        declared.push(payload);
        return { registration_token: "token-1" };
      })
    ),
    implement(routerReconcile, (payload) =>
      Effect.sync(() => {
        reconciled.push(payload);
        return { count: 1 };
      })
    )
  );
  return { declared, observed, reconciled, standIns };
};

const withLink = async <A, E>(
  use: (
    seen: ReturnType<typeof router>,
    fake: FakeEdge
  ) => Effect.Effect<A, E, IIIWorker>,
  /** Voice-list answers set before the worker starts, so its first round meets them. */
  listAnswers: readonly number[] = []
) => {
  const seen = router();
  return await Effect.runPromise(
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
              name: "provider-edge",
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
};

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
  assert.equal(first?.token, undefined);
  const [models] = seen.reconciled[0]?.models ?? [];
  assert.equal(models?.id, "edge");
  assert.equal(models?.speech.modality, "tts");
  assert.deepEqual(models?.speech.languages, ["de", "en"]);
  // The token the router issued travels with what follows.
  assert.equal(seen.reconciled[0]?.token, "token-1");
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
  assert.equal(seen.declared[1]?.token, "token-1");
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
    [503, 503]
  );
  assert.ok(seen.declared.length >= 2);
});
