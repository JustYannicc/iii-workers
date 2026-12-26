// The worker as llm-router's NeMo speech-to-text provider: one file-mode model, declared on
// startup and every router-ready event, with the registration token kept in iii's state.
import { randomUUID } from "node:crypto";

import { Effect, Layer, Queue, Schedule, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  observe,
  sayingChanges,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { onRouterReady } from "./contracts.ts";

const PROVIDER = "nemo";
const WORKER = "provider-nemo";
const TOKEN_KEY = "registration_token";

/** llm-router answered the declaration with another provider's registration, or none. */
class UnexpectedRegistration extends Schema.TaggedError<UnexpectedRegistration>()(
  "UnexpectedRegistration",
  {}
) {}

const Model = Schema.Struct({
  context_window: Schema.Int,
  display_name: Schema.optionalKey(Schema.String),
  id: Schema.String,
  max_output_tokens: Schema.Int,
  provider: Schema.String,
  speech: Schema.Struct({
    languages: Schema.Array(Schema.String),
    modality: Schema.Literal("stt"),
    streaming: Schema.Boolean,
  }),
});

const modelRecord = (id: string): typeof Model.Type => ({
  context_window: 0,
  display_name: id,
  id,
  max_output_tokens: 0,
  provider: PROVIDER,
  speech: { languages: ["en", "de"], modality: "stt", streaming: false },
});

/** The parts of llm-router's current ProviderDeclaration used by this worker. */
export const routerRegister = defineFunction({
  description: "Declares the NeMo speech-to-text provider to llm-router.",
  id: "router::provider::register",
  input: Schema.Struct({
    credential_optional: Schema.optionalKey(Schema.Boolean),
    display_name: Schema.optionalKey(Schema.String),
    id: Schema.String,
    models: Schema.optionalKey(Schema.Array(Model)),
    supports_model_listing: Schema.optionalKey(Schema.Boolean),
    token: Schema.NonEmptyString,
    worker_id: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    id: Schema.String,
    ok: Schema.Boolean,
    registration_token: Schema.String,
  }),
});

const declaration = (id: string) => ({
  credential_optional: true,
  display_name: "NeMo Speech",
  id: PROVIDER,
  models: [modelRecord(id)],
  supports_model_listing: false,
  worker_id: WORKER,
});

/** The one registration lifecycle, including retries while state or llm-router comes up. */
export const registration = (
  model: string | undefined
): Layer.Layer<never, never, IIIWorker> =>
  Layer.effectDiscard(
    Effect.gen(function* registerProvider() {
      if (model === undefined) {
        yield* Effect.logWarning(
          "provider-nemo is inactive. Set NEMO_ASR_PORT and NEMO_ASR_MODEL and restart."
        );
        yield* Layer.build(
          serve(implement(onRouterReady, () => Effect.succeed({ ok: false })))
        );
        return;
      }
      const kicks = yield* Queue.sliding<"register">(1);
      const ready = implement(onRouterReady, () =>
        Queue.offer(kicks, "register").pipe(Effect.as({ ok: true }))
      );
      yield* Layer.build(serve(ready));

      // Claim once, before registering. Concurrent starts and lost replies
      // must reuse the same binding, including after a restart.
      const declare = Effect.gen(function* declareProvider() {
        const candidate = randomUUID();
        const slot = yield* call(stateSwap, {
          scope: WORKER,
          key: TOKEN_KEY,
          value: candidate,
        });
        // A kept token that is no text fails as SchemaError, the only one here.
        const held = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(
          slot.swapped ? candidate : slot.current
        );
        const answer = yield* call(routerRegister, {
          ...declaration(model),
          token: held,
        });
        if (
          !answer.ok ||
          answer.id !== PROVIDER ||
          answer.registration_token !== held
        ) {
          return yield* new UnexpectedRegistration();
        }
      });
      const declareUntilAccepted = declare.pipe(
        sayingChanges("registering NeMo with llm-router"),
        Effect.retry(
          Schedule.min([
            Schedule.exponential("500 millis"),
            Schedule.spaced("10 seconds"),
          ])
        )
      );

      yield* Queue.offer(kicks, "register");
      yield* Queue.take(kicks).pipe(
        Effect.andThen(declareUntilAccepted),
        Effect.forever,
        Effect.forkScoped
      );

      yield* observe(
        { capture: ["output"], function_id: "router::on-ready" },
        onRouterReady,
        { id: "provider-nemo-router-ready" }
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "provider-nemo could not observe router::on-ready",
            cause
          )
        ),
        Effect.forkScoped
      );
    })
  );
