// narration::batch on a test worker, with stand-ins for what it calls: iii's model router, the
// voice worker's presets and iii's storage worker, answered in `intercept` as those workers
// would answer, each decoding what it was sent with that worker's request schema. iii's state
// worker is the test layer's own, in memory.
import { readFileSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { batchLive } from "../src/batch.ts";
import { batchesLive } from "../src/batches.ts";
import { SpeakRequestSchema } from "../src/callees.ts";
import type { SpeakAnswer, SpeakRequest } from "../src/callees.ts";
import { JobEventSchema, onJob } from "../src/contracts.ts";
import type { JobEvent } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import type { NarrationSettings } from "../src/settings.ts";

export const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url));

/** The router refusing, as iii's code and message. */
export interface Refusal {
  readonly fail: { readonly code: string; readonly message: string };
}

/** The router's answer for a request. */
export type Speak = (
  request: SpeakRequest
) => SpeakAnswer | Refusal | Effect.Effect<SpeakAnswer, CallFailed>;

/** An Ogg Opus clip of 1.37 seconds, as the router says, with a word time for every word of `text`. */
export const opusClip = (
  request: SpeakRequest,
  extra: Partial<SpeakAnswer> = {}
): SpeakAnswer => ({
  audio_base64: fixture("c.ogg").toString("base64"),
  characters_billed: request.text.length,
  duration_secs: 1.37,
  mime: "audio/ogg",
  model: request.model ?? "default",
  provider: "test-speech",
  voice: request.voice ?? null,
  words: request.text
    .split(/\s+/u)
    .filter((word) => !word.startsWith("["))
    .map((text, index) => ({
      end: index * 0.25 + 0.2,
      start: index * 0.25,
      text,
    })),
  ...extra,
});

/** A preset as the voice worker keeps it. */
export interface PresetRecord {
  readonly chain: readonly {
    readonly model: string;
    readonly voice?: string;
    readonly settings?: Readonly<Record<string, number>>;
    readonly where?: "engine" | "device";
  }[];
  readonly fallback?: "chain" | "fail";
  readonly tags?: {
    readonly tag: string;
    readonly placement: "clause" | "sentence";
  };
}

export interface World {
  readonly speak?: Speak;
  /** Presets by id; "absent": the voice worker has no presets functions. */
  readonly presets?: Readonly<Record<string, PresetRecord>> | "absent";
  /** voice::settings::get's record, as far as languages go. */
  readonly voiceSettings?: {
    readonly default_language?: string;
    readonly languages: Readonly<Record<string, { readonly speak?: string }>>;
  };
  /** iii's state worker answers every read with a TIMEOUT. */
  readonly stateDown?: boolean;
  /** While this says so, iii's state worker answers every read with a TIMEOUT. */
  readonly stateReadsDown?: () => boolean;
  /** While this says so, iii's state worker refuses every write (reads still answer). */
  readonly stateWritesDown?: () => boolean;
  /** While this says so, a compare-and-set answers TIMEOUT and lands a moment later. */
  readonly lateSwaps?: () => boolean;
  /** iii's storage worker is not on the engine. */
  readonly storageAbsent?: boolean;
  /** iii's storage worker fails every call with this message (its JSON error). */
  readonly storageFails?: string;
  /** iii's storage worker answers every headObject with this message, as S3 does without list rights. */
  readonly headFails?: string;
  /** iii's storage worker fails every clip's put with this message (the bucket's probe passes). */
  readonly putFails?: string;
  readonly settings?: Partial<NarrationSettings>;
  readonly state?: MemoryState;
}

const ObjectRequestSchema = Schema.Struct({
  body_base64: Schema.optionalKey(Schema.String),
  bucket: Schema.String,
  content_type: Schema.optionalKey(Schema.String),
  key: Schema.String,
});
const PresetRequestSchema = Schema.Struct({ id: Schema.String });

const refusal = (functionId: string, code: string, message: string) =>
  Effect.fail(new CallFailed({ code, functionId, message }));

export const makeWorld = (world: World = {}) => {
  const stored = new Map<string, { body: string; type: string }>();
  const deleted: string[] = [];
  const events: WideEvent[] = [];
  const jobs: JobEvent[] = [];
  const spoken: SpeakRequest[] = [];
  const landedLate: string[] = [];
  const calls = { deleted, events, jobs, landedLate, spoken };

  const speak = (functionId: string, payload: SpeakRequest) => {
    calls.spoken.push(payload);
    const said = (world.speak ?? ((request) => opusClip(request)))(payload);
    if (Effect.isEffect(said)) {
      return said;
    }
    return "fail" in said
      ? refusal(functionId, said.fail.code, said.fail.message)
      : Effect.succeed(said);
  };

  const voice = (functionId: string, id: string) => {
    const { presets } = world;
    if (presets === "absent" || presets === undefined) {
      return refusal(
        functionId,
        "function_not_found",
        `${functionId} is not registered`
      );
    }
    if (functionId === "voice::settings::get") {
      return Effect.succeed(world.voiceSettings ?? {});
    }
    const found = presets[id];
    // As the voice worker answers: the preset flattened beside its id and languages.
    return found === undefined
      ? refusal(functionId, "invocation_failed", `no preset \`${id}\``)
      : Effect.succeed({ id, languages: [], ...found });
  };

  const storage = (
    functionId: string,
    object: typeof ObjectRequestSchema.Type
  ) => {
    if (world.headFails !== undefined && functionId === "storage::headObject") {
      return refusal(functionId, "invocation_failed", world.headFails);
    }
    if (
      world.putFails !== undefined &&
      functionId === "storage::putObject" &&
      !object.key.endsWith("/.ready")
    ) {
      return refusal(
        functionId,
        "invocation_failed",
        `handler error: ${world.putFails}`
      );
    }
    if (world.storageFails !== undefined) {
      return refusal(
        functionId,
        "invocation_failed",
        `handler error: ${world.storageFails}`
      );
    }
    if (world.storageAbsent === true) {
      return refusal(
        functionId,
        "function_not_found",
        `${functionId} is not registered`
      );
    }
    const at = `${object.bucket}/${object.key}`;
    const found = stored.get(at);
    if (functionId === "storage::putObject") {
      stored.set(at, {
        body: object.body_base64 ?? "",
        type: object.content_type ?? "",
      });
      return Effect.succeed({
        etag: "e1",
        size: Buffer.byteLength(object.body_base64 ?? "", "base64"),
      });
    }
    if (functionId === "storage::deleteObject") {
      calls.deleted.push(at);
      stored.delete(at);
      return Effect.succeed({ deleted: true });
    }
    return found === undefined
      ? refusal(
          functionId,
          "invocation_failed",
          // As iii's storage worker says it, behind the prefix its SDK puts there.
          `handler error: ${JSON.stringify({
            bucket: object.bucket,
            code: "OBJECT_NOT_FOUND",
            key: object.key,
          })}`
        )
      : Effect.succeed({
          content_type: found.type,
          etag: "e1",
          last_modified: "2026-12-01T00:00:00Z",
          size: Buffer.byteLength(found.body, "base64"),
        });
  };

  const layerOf = (state: MemoryState) =>
    serve(batchLive, implement(onJob, Effect.succeed)).pipe(
      Layer.provide(batchesLive),
      Layer.provide(
        settings.of({
          bucket: "narration",
          concurrency: 2,
          maxClips: 50,
          speakTimeoutSeconds: 150,
          timeoutMinutes: 5,
          waitSeconds: 20,
          ...world.settings,
        })
      ),
      Layer.provideMerge(
        testLayer({
          intercept: ({ functionId, payload }, proceed) => {
            if (
              functionId === "state::get" &&
              (world.stateDown === true || world.stateReadsDown?.() === true)
            ) {
              return refusal(functionId, "TIMEOUT", "state did not answer");
            }
            if (
              functionId === "state::compare-and-set" &&
              world.lateSwaps?.() === true
            ) {
              // Sent, unanswered, and applied after the caller gave up on it.
              return Effect.forkDetach(
                Effect.sleep("20 millis").pipe(
                  Effect.andThen(proceed),
                  Effect.ignore,
                  Effect.andThen(
                    Effect.sync(() => {
                      landedLate.push(functionId);
                    })
                  )
                )
              ).pipe(
                Effect.andThen(
                  refusal(functionId, "TIMEOUT", "state did not answer")
                )
              );
            }
            if (
              (functionId === "state::set" ||
                functionId === "state::compare-and-set") &&
              world.stateWritesDown?.() === true
            ) {
              return refusal(functionId, "TIMEOUT", "state did not answer");
            }
            if (functionId === onJob.id) {
              calls.jobs.push(
                Schema.decodeUnknownSync(JobEventSchema)(payload)
              );
              return proceed;
            }
            // Each stand-in decodes what it was sent as that worker would.
            if (functionId === "router::speak") {
              return speak(
                functionId,
                Schema.decodeUnknownSync(SpeakRequestSchema)(payload)
              );
            }
            if (functionId.startsWith("voice::")) {
              const asked =
                Schema.decodeUnknownOption(PresetRequestSchema)(payload);
              return voice(
                functionId,
                asked._tag === "Some" ? asked.value.id : ""
              );
            }
            if (functionId.startsWith("storage::")) {
              return storage(
                functionId,
                Schema.decodeUnknownSync(ObjectRequestSchema)(payload)
              );
            }
            return proceed;
          },
          name: manifest.name,
          onEvent: (event) => {
            calls.events.push(event);
          },
          state,
        })
      )
    );

  const state = world.state ?? memoryState();
  // One run is one process of the worker: what it does inside shares the batches under way.
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(layerOf(state)))
    );
  return { calls, run, state, stored };
};
