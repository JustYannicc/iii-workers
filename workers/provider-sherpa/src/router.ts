// llm-router's side: this worker declares itself as provider `sherpa` with its installed models
// (each speech model with its direction and languages), reconciles that list after every install or
// removal, and declares again whenever the router starts. Its registration token is kept in
// iii's state, where the stock providers keep theirs.
import { randomUUID } from "node:crypto";

import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
  Semaphore,
} from "effect";
import {
  call,
  defineFunction,
  observe,
  saidOnce,
  failureName,
} from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import { onRouterReady } from "./contracts.ts";
import { Models } from "./store.ts";
import type { Installed } from "./store.ts";

export const PROVIDER = "sherpa";
const SCOPE = "provider-sherpa";
const TOKEN_KEY = "registration_token";

const SpeechModel = Schema.Struct({
  context_window: Schema.Int,
  display_name: Schema.String,
  id: Schema.String,
  max_output_tokens: Schema.Int,
  provider: Schema.String,
  speech: Schema.Struct({
    languages: Schema.Array(Schema.String),
    modality: Schema.Literals(["stt", "tts"]),
    streaming: Schema.Boolean,
  }),
});

// llm-router's provider protocol, as far as this worker uses it
// (https://github.com/iii-hq/workers/tree/main/llm-router).
export const register = defineFunction({
  description: "Declare a provider to llm-router.",
  id: "router::provider::register",
  input: Schema.Struct({
    credential_optional: Schema.Boolean,
    display_name: Schema.String,
    id: Schema.String,
    locality: Schema.Literal("local"),
    models: Schema.Array(SpeechModel),
    supports_model_listing: Schema.Boolean,
    supports_voice_listing: Schema.Boolean,
    token: Schema.optionalKey(Schema.String),
    worker_id: Schema.String,
  }),
  output: Schema.Struct({
    registration_token: Schema.optionalKey(Schema.String),
  }),
});

export const reconcile = defineFunction({
  description: "Replace a provider's slice of llm-router's catalog.",
  id: "router::models::reconcile",
  input: Schema.Struct({
    models: Schema.Array(SpeechModel),
    provider: Schema.String,
    token: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Unknown,
});

/** The catalog record llm-router keeps for one installed model. */
export const modelRecord = (model: Installed): typeof SpeechModel.Type => ({
  context_window: 0,
  display_name: model.entry.title,
  id: model.entry.id,
  max_output_tokens: 0,
  provider: PROVIDER,
  speech: {
    languages: model.entry.languages,
    modality: model.entry.family === "parakeet" ? "stt" : "tts",
    // Every model that listens also writes while speech is said (provider::sherpa::transcribe_live).
    streaming: model.entry.family === "parakeet",
  },
});

export class Router extends Context.Service<
  Router,
  {
    /** Declare to the router with the installed models, then set its catalog slice to them. */
    readonly declare: Effect.Effect<number, CallFailed>;
    /** Tell the router the installed models changed; declares again when it lost us. */
    readonly sync: Effect.Effect<number, CallFailed>;
    /** Declare in the worker's own scope, trying again while the router settles; returns at once. */
    readonly declareSoon: Effect.Effect<void>;
  }
>()("provider-sherpa/Router") {}

/** A token the router issued; an empty one is none. */
const tokenOf = (value: string | undefined) =>
  value === "" ? undefined : value;

/** While the router or the state worker settles after a start: about half a minute in all. */
const SETTLING = {
  schedule: Schedule.exponential(Duration.millis(500)),
  times: 6,
};

export const routerLive = Layer.effect(
  Router,
  Effect.gen(function* makeRouter() {
    const models = yield* Models;
    const scope = yield* Effect.scope;
    const worker = yield* Effect.context<IIIWorker>();
    // One talk with the router at a time, so an older model list never lands after a newer one.
    const turn = yield* Semaphore.make(1);
    const records = models.all.pipe(Effect.map((all) => all.map(modelRecord)));
    // The provider's token, once read or made and kept. The router binds the provider to the
    // token it first sees, and takes one presented then; so the worker makes its own and keeps
    // it in state before it ever presents it. A token it could not keep is never presented,
    // since after a restart the worker could not present it again.
    let kept: string | undefined;
    const keep = (value: string) =>
      call(stateSet, { key: TOKEN_KEY, scope: SCOPE, value }).pipe(
        Effect.andThen(
          Effect.sync(() => {
            kept = value;
            return value;
          })
        )
      );
    const token = Effect.suspend(() =>
      kept === undefined
        ? call(stateGet, { key: TOKEN_KEY, scope: SCOPE }).pipe(
            Effect.flatMap((stored) => {
              const found = Schema.decodeUnknownOption(Schema.String)(stored);
              return Option.isSome(found) && found.value !== ""
                ? Effect.sync(() => {
                    kept = found.value;
                    return found.value;
                  })
                : keep(randomUUID());
            })
          )
        : Effect.succeed(kept)
    );
    // The router keeps its old slice when a declaration lists no models: set it outright, from
    // the list as it is now.
    const reconcileNow = Effect.gen(function* reconcileModels() {
      const held = yield* token;
      const listed = yield* records;
      yield* call(reconcile, {
        models: listed,
        provider: PROVIDER,
        token: held,
      });
      return listed.length;
    });
    const declareUnlocked = Effect.gen(function* declareProvider() {
      const held = yield* token;
      const answer = yield* call(register, {
        credential_optional: true,
        display_name: "sherpa-onnx (local)",
        id: PROVIDER,
        // Nothing leaves the machine and nothing is charged: voice says so where a person chooses.
        locality: "local",
        models: yield* records,
        supports_model_listing: true,
        supports_voice_listing: true,
        token: held,
        worker_id: "provider-sherpa",
      });
      const issued = tokenOf(answer.registration_token);
      if (issued !== undefined && issued !== held) {
        yield* keep(issued);
      }
      return yield* reconcileNow;
    });
    const declare = turn.withPermits(1)(declareUnlocked);
    const sync = turn.withPermits(1)(
      reconcileNow.pipe(Effect.catch(() => declareUnlocked))
    );
    return {
      declare: declare.pipe(Effect.provide(worker)),
      declareSoon: declare.pipe(
        Effect.retry(SETTLING),
        saidOnce("provider-sherpa declaring to llm-router"),
        Effect.provide(worker),
        Effect.forkIn(scope),
        Effect.asVoid
      ),
      sync: sync.pipe(Effect.provide(worker)),
    };
  })
);

/** Every router start reaches onRouterReady, which declares again; the observer waits while it is away. */
export const followRouter = Layer.effectDiscard(
  observe(
    { capture: ["output"], function_id: "router::on-ready" },
    onRouterReady,
    { id: "provider-sherpa-router-ready" }
  ).pipe(
    Effect.catchTag("ObserveFailed", (failure) =>
      Effect.logWarning(
        `provider-sherpa could not observe router::on-ready: ${failureName(failure)}`
      )
    )
  )
);
