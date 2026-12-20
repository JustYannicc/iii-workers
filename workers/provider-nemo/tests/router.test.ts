import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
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
import { test } from "vitest";

import { onRouterReady, transcribe } from "../src/contracts.ts";
import { transcribeLive } from "../src/handler.ts";
import { endpoint } from "../src/recognition.ts";
import { registration, routerRegister } from "../src/router.ts";

const MODEL = "nemotron-3.5-streaming";
const TokenWrite = Schema.Struct({ value: Schema.String });

const router = () => {
  const registered: (typeof routerRegister.input.Type)[] = [];
  const observed: Parameters<NonNullable<TestLayerOptions["onObserve"]>>[0][] =
    [];
  const standIns = serve(
    implement(routerRegister, (input) =>
      Effect.sync(() => {
        registered.push(input);
        return {
          id: input.id,
          ok: true,
          registration_token: input.token,
        };
      })
    )
  );
  return { observed, registered, standIns };
};

const withRegistration = async <A, E>(
  use: (seen: ReturnType<typeof router>) => Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly intercept?: TestLayerOptions["intercept"];
    readonly state?: TestLayerOptions["state"];
  } = {}
) => {
  const seen = router();
  return await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* linked() {
        const testOptions: TestLayerOptions = {
          name: "provider-nemo",
          onObserve: (observer) => {
            seen.observed.push(observer);
          },
          state: options.state ?? memoryState(),
        };
        const configuredTestOptions =
          options.intercept === undefined
            ? testOptions
            : { ...testOptions, intercept: options.intercept };
        const worker = Layer.mergeAll(registration(MODEL), seen.standIns).pipe(
          Layer.provideMerge(testLayer(configuredTestOptions))
        );
        return yield* use(seen).pipe(Effect.provide(worker));
      })
    )
  );
};

test("without a host binding both functions answer without advertising a model or accepting audio", async () => {
  const server = endpoint(undefined, undefined);
  const calls: string[] = [];
  const worker = Layer.merge(
    serve(transcribeLive(server)),
    registration(server?.model)
  ).pipe(
    Layer.provideMerge(
      testLayer({
        name: "provider-nemo",
        intercept: (sent, proceed) => {
          calls.push(sent.functionId);
          return proceed;
        },
        onObserve: () => assert.fail("no router observer without a model"),
      })
    )
  );
  await Effect.runPromise(
    Effect.gen(function* inactive() {
      assert.deepEqual(yield* call(onRouterReady, {}), { ok: false });
      const failure = yield* Effect.flip(
        call(transcribe, { audio_base64: "" })
      );
      assert.equal(failure._tag, "RecognitionFailed");
      assert.equal(failure.reason, "unavailable");
    }).pipe(Effect.provide(worker))
  );
  assert.ok(!calls.includes("state::compare-and-set"));
  assert.ok(!calls.includes(routerRegister.id));
});

test("declares one non-streaming STT model after keeping its token", async () => {
  const seen = await withRegistration((link) =>
    waitFor("the provider registered", () => link.registered.length > 0).pipe(
      Effect.as(link)
    )
  );
  const [first] = seen.registered;
  assert.equal(first?.id, "nemo");
  assert.equal(first?.worker_id, "provider-nemo");
  assert.equal(first?.credential_optional, true);
  assert.equal(first?.supports_model_listing, false);
  assert.notEqual(first?.token, undefined);
  assert.notEqual(first?.token, "");
  assert.deepEqual(first?.models, [
    {
      context_window: 0,
      display_name: MODEL,
      id: MODEL,
      max_output_tokens: 0,
      provider: "nemo",
      speech: { languages: ["en", "de"], modality: "stt", streaming: false },
    },
  ]);
  assert.deepEqual(seen.observed, [
    {
      options: { id: "provider-nemo-router-ready" },
      source: { capture: ["output"], function_id: "router::on-ready" },
      target: onRouterReady.id,
    },
  ]);
});

test("registers again on router-ready with its kept token", async () => {
  const seen = await withRegistration((link) =>
    Effect.gen(function* routerRestarts() {
      yield* waitFor(
        "the first registration",
        () => link.registered.length > 0
      );
      assert.deepEqual(yield* call(onRouterReady, {}), { ok: true });
      yield* waitFor(
        "the second registration",
        () => link.registered.length > 1
      );
      return link;
    })
  );
  assert.equal(seen.registered[1]?.token, seen.registered[0]?.token);
  assert.equal(seen.registered[1]?.models?.length, 1);
});

test("reuses the registration token after the worker restarts", async () => {
  const state = memoryState();
  const first = await withRegistration(
    (link) =>
      waitFor("the first registration", () => link.registered.length > 0).pipe(
        Effect.as(link)
      ),
    { state }
  );
  const restarted = await withRegistration(
    (link) =>
      waitFor(
        "the restarted registration",
        () => link.registered.length > 0
      ).pipe(Effect.as(link)),
    { state }
  );
  assert.equal(restarted.registered[0]?.token, first.registered[0]?.token);
});

test("does not register until its new token is kept in state", async () => {
  const writes: string[] = [];
  let refused = false;
  const seen = await withRegistration(
    (link) =>
      waitFor(
        "the provider registered after state returned",
        () => link.registered.length > 0
      ).pipe(Effect.as(link)),
    {
      intercept: (sent, proceed) => {
        if (sent.functionId === "state::compare-and-set") {
          writes.push(Schema.decodeUnknownSync(TokenWrite)(sent.payload).value);
          if (!refused) {
            refused = true;
            return Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: sent.functionId,
                message: "state is away",
              })
            );
          }
        }
        return proceed;
      },
    }
  );
  assert.equal(writes.length, 2);
  assert.equal(seen.registered[0]?.token, writes[1]);
  assert.notEqual(seen.registered[0]?.token, writes[0]);
});
