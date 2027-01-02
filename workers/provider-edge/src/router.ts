// Edge declares itself to llm-router at start and on every router::on-ready.
// https://github.com/iii-hq/workers/tree/main/llm-router
import { randomUUID } from "node:crypto";

import { Effect, Layer, Queue, Ref, Schedule, Schema, Scope } from "effect";
import {
  CallFailed,
  call,
  EvlogLogger,
  implement,
  observe,
  sayingChanges,
  serve,
} from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { stateGet, stateSwap } from "iii-effect/state";

import {
  MODEL_ID,
  onRouterReady,
  PROVIDER_ID,
  refreshModels,
} from "./contracts.ts";
import { settings } from "./settings.ts";
import { languagesOf, Voices } from "./voices.ts";

const WORKER = "provider-edge";
const TOKEN_SLOT = { key: "registration_token", scope: WORKER };
const ROUTER_TIMEOUT = "15 seconds";
/** How long after a round without Edge's list the next one starts. */
const LANGUAGES_AGAIN = "1 minute";

/** A speech model as the router's catalog records it (`llm_router::types::model::Model`). */
const SpeechModel = Schema.Struct({
  context_window: Schema.Int,
  display_name: Schema.String,
  id: Schema.String,
  max_output_tokens: Schema.Int,
  provider: Schema.String,
  speech: Schema.Struct({
    languages: Schema.Array(Schema.String),
    modality: Schema.Literal("tts"),
    streaming: Schema.Boolean,
  }),
});

const speechModel = (
  languages: readonly string[]
): typeof SpeechModel.Type => ({
  context_window: 0,
  display_name: "Microsoft Edge voices",
  id: MODEL_ID,
  max_output_tokens: 0,
  provider: PROVIDER_ID,
  speech: { languages, modality: "tts", streaming: false },
});

class MalformedRegistrationToken extends Schema.TaggedError<MalformedRegistrationToken>()(
  "MalformedRegistrationToken",
  {}
) {}

/** What the worker declares (`ProviderDeclaration`), the parts it sets. */
export const routerRegister = defineFunction({
  description: "Declares the Edge speech provider to llm-router.",
  id: "router::provider::register",
  input: Schema.Struct({
    credential_optional: Schema.Boolean,
    display_name: Schema.String,
    icon_svg: Schema.String,
    id: Schema.String,
    models: Schema.Array(SpeechModel),
    supports_model_listing: Schema.Boolean,
    supports_voice_listing: Schema.Boolean,
    token: Schema.NonEmptyString,
    worker_id: Schema.String,
  }),
  output: Schema.Struct({
    id: Schema.String,
    ok: Schema.Boolean,
    registration_token: Schema.String,
  }),
  returnsCredential: "Only the provider uses its token to update the router.",
});

export const routerReconcile = defineFunction({
  description: "Replaces a provider's models in llm-router's catalog.",
  id: "router::models::reconcile",
  input: Schema.Struct({
    models: Schema.Array(SpeechModel),
    provider: Schema.String,
    token: Schema.NonEmptyString,
  }),
  output: Schema.Struct({ count: Schema.optionalKey(Schema.Int) }),
});

const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 9v6h4l5 4V5L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>';

/** No key, speech only, voices listed. */
export const declaration = (languages: readonly string[]) => ({
  credential_optional: true,
  display_name: "Microsoft Edge",
  icon_svg: ICON,
  id: PROVIDER_ID,
  models: [speechModel(languages)],
  supports_model_listing: true,
  supports_voice_listing: true,
  worker_id: WORKER,
});

// Never put the contents of a malformed slot in an error.
const checkedToken = Effect.filterOrFail(
  Schema.is(Schema.NonEmptyString),
  () => new MalformedRegistrationToken()
);

/** Claim before declaring so a lost reply, a restart and concurrent starts all keep one binding. */
const declareOnce = (languages: readonly string[]) =>
  Effect.gen(function* declare() {
    const candidate = randomUUID();
    const held = yield* call(stateSwap, {
      ...TOKEN_SLOT,
      value: candidate,
    }).pipe(
      Effect.map((slot) => (slot.swapped ? candidate : slot.current)),
      checkedToken
    );
    const answer = yield* call(
      routerRegister,
      { ...declaration(languages), token: held },
      { timeout: ROUTER_TIMEOUT }
    );
    if (
      !answer.ok ||
      answer.id !== PROVIDER_ID ||
      answer.registration_token !== held
    ) {
      return yield* new CallFailed({
        code: "invalid_output",
        functionId: routerRegister.id,
        message: "The router did not confirm Edge's registration.",
      });
    }
    return held;
  });

/** The model's languages from Edge's list, told to the router. Answers how many models. */
const reconcile = (token: string, fresh: boolean) =>
  Effect.gen(function* reconcileModels() {
    const current = yield* settings.get;
    const rows = yield* (yield* Voices).list(current.voiceListHours, fresh);
    yield* call(
      routerReconcile,
      {
        models: [speechModel(languagesOf(rows))],
        provider: PROVIDER_ID,
        token,
      },
      { timeout: ROUTER_TIMEOUT }
    );
    return 1;
  });

export const refreshModelsLive = implement(refreshModels, () =>
  Effect.gen(function* refresh() {
    const log = yield* EvlogLogger;
    const count = yield* call(stateGet, TOKEN_SLOT).pipe(
      checkedToken,
      Effect.flatMap((held) => reconcile(held, true)),
      Effect.catchTag(["CallFailed", "MalformedRegistrationToken"], (failed) =>
        Effect.sync(() => {
          const router =
            failed._tag === "CallFailed" ? failed.code : failed._tag;
          log.set({ refresh: { router } });
          return 0;
        })
      )
    );
    log.set({ refresh: { count } });
    return { count, ok: count > 0 };
  })
);

const sayNoLanguages = (failure: { readonly _tag: string }) =>
  Effect.logWarning(
    `the router has no languages for edge yet (${failure._tag})`
  );

/**
 * Declares at start and again on each `router::on-ready`, in the background: a router that is not
 * running yet never holds the worker up. Declaring is retried until it lands, backing off to every
 * 10 s, as the stock providers do; then the languages follow from Edge's list.
 */
export const routerLink = Layer.effectDiscard(
  Effect.gen(function* link() {
    // At most one round waits: a second ready event during a round asks for one more, not two.
    const kicks = yield* Queue.sliding<"declare">(1);
    const ready = implement(onRouterReady, () =>
      Queue.offer(kicks, "declare").pipe(Effect.as({ ok: true }))
    );
    yield* Layer.build(serve(ready, refreshModelsLive));
    // With the languages already known, so a router that starts again keeps listing them.
    const voices = yield* Voices;
    const declareUntilAccepted = voices.cached.pipe(
      Effect.flatMap((rows) => declareOnce(languagesOf(rows ?? []))),
      sayingChanges("declaring Edge's voices to llm-router"),
      Effect.retry(
        Schedule.min([
          Schedule.exponential("500 millis"),
          Schedule.spaced("10 seconds"),
        ])
      )
    );
    // A round that ends without the languages (Edge's list unread, the router gone again) asks
    // for another a while later, off the loop, so a ready event meanwhile is served at once.
    // At most one such request waits at a time, however many rounds fail meanwhile.
    const scope = yield* Scope.Scope;
    const waiting = yield* Ref.make(false);
    const askAgainLater = (failure: { readonly _tag: string }) =>
      sayNoLanguages(failure).pipe(
        Effect.andThen(Ref.getAndSet(waiting, true)),
        Effect.flatMap((already) =>
          already
            ? Effect.void
            : Effect.sleep(LANGUAGES_AGAIN).pipe(
                Effect.andThen(Ref.set(waiting, false)),
                Effect.andThen(Queue.offer(kicks, "declare")),
                Effect.forkIn(scope),
                Effect.asVoid
              )
        )
      );
    const round = declareUntilAccepted.pipe(
      Effect.flatMap((held) => reconcile(held, false)),
      Effect.catch(askAgainLater)
    );
    yield* Queue.offer(kicks, "declare");
    yield* Queue.take(kicks).pipe(
      Effect.andThen(round),
      Effect.forever,
      Effect.forkScoped
    );
    // Waits while llm-router is not running; every start of it then reaches the target.
    yield* observe(
      { capture: ["output"], function_id: "router::on-ready" },
      onRouterReady
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("router::on-ready is not observed", cause)
      ),
      Effect.forkScoped
    );
  })
);
