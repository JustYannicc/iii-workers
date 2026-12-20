// The worker as llm-router's speech provider `edge`, the way iii's own provider workers do it
// (provider-elevenlabs' register.rs): declare with `router::provider::register`, keep the
// registration token it returns in `state` under the worker's name, declare again on every
// `router::on-ready`, and tell the router the model's languages with `router::models::reconcile`.
// https://github.com/iii-hq/workers/tree/main/llm-router
import {
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Schedule,
  Schema,
  Scope,
} from "effect";
import {
  call,
  EvlogLogger,
  implement,
  observe,
  sayingChanges,
  serve,
} from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { stateGet, stateSet } from "iii-effect/state";

import {
  MODEL_ID,
  onRouterReady,
  PROVIDER_ID,
  refreshModels,
} from "./contracts.ts";
import { settings } from "./settings.ts";
import { languagesOf, Voices } from "./voices.ts";

const WORKER = "provider-edge";
const TOKEN_KEY = "registration_token";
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

const token = Schema.optionalKey(
  Schema.String.annotate({
    description: "The registration token the router issued before.",
  })
);

/** What the worker declares (`ProviderDeclaration`), the parts it sets. */
export const routerRegister = defineFunction({
  description:
    "Declares a provider to llm-router; answers the registration token to keep.",
  id: "router::provider::register",
  input: Schema.Struct({
    credential_optional: Schema.Boolean,
    display_name: Schema.String,
    icon_svg: Schema.String,
    id: Schema.String,
    models: Schema.Array(SpeechModel),
    supports_model_listing: Schema.Boolean,
    supports_voice_listing: Schema.Boolean,
    token,
    worker_id: Schema.String,
  }),
  output: Schema.Struct({
    registration_token: Schema.optionalKey(Schema.String),
  }),
});

export const routerReconcile = defineFunction({
  description: "Replaces a provider's models in llm-router's catalog.",
  id: "router::models::reconcile",
  input: Schema.Struct({
    models: Schema.Array(SpeechModel),
    provider: Schema.String,
    token,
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

const decodeToken = Schema.decodeUnknownOption(Schema.String);

/** The kept token, or none: a router that holds one refuses the declaration until it is back. */
const storedToken = call(stateGet, { key: TOKEN_KEY, scope: WORKER }).pipe(
  sayingChanges("reading the kept registration token"),
  Effect.option,
  Effect.map((found) =>
    Option.getOrUndefined(found.pipe(Option.flatMap(decodeToken)))
  )
);

const withToken = <T extends object>(payload: T, kept: string | undefined) =>
  kept === undefined ? payload : { ...payload, token: kept };

/** One declaration: with the kept token, keeping the one the router answers. */
const declareOnce = (languages: readonly string[]) =>
  Effect.gen(function* declare() {
    const kept = yield* storedToken;
    const answer = yield* call(
      routerRegister,
      withToken(declaration(languages), kept),
      { timeout: ROUTER_TIMEOUT }
    );
    const issued = answer.registration_token;
    if (issued !== undefined && issued !== kept) {
      yield* call(stateSet, {
        key: TOKEN_KEY,
        scope: WORKER,
        value: issued,
      }).pipe(
        Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 4 })
      );
    }
  });

/** The model's languages from Edge's list, told to the router. Answers how many models. */
const reconcile = (fresh: boolean) =>
  Effect.gen(function* reconcileModels() {
    const current = yield* settings.get;
    const rows = yield* (yield* Voices).list(current.voiceListHours, fresh);
    const kept = yield* storedToken;
    yield* call(
      routerReconcile,
      withToken(
        { models: [speechModel(languagesOf(rows))], provider: PROVIDER_ID },
        kept
      ),
      { timeout: ROUTER_TIMEOUT }
    );
    return 1;
  });

export const refreshModelsLive = implement(refreshModels, () =>
  Effect.gen(function* refresh() {
    const log = yield* EvlogLogger;
    const count = yield* reconcile(true).pipe(
      Effect.catchTag("CallFailed", (failed) =>
        Effect.sync(() => {
          log.set({ refresh: { router: failed.code } });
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
      Effect.tapError((failed) =>
        Effect.logWarning(
          `llm-router did not take the declaration (${failed.code})`
        )
      ),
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
      Effect.andThen(reconcile(false)),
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
