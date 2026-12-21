import { Effect, Schema } from "effect";
import { call, defineFunction, implement, isObserved, raise } from "iii-effect";

import {
  CaptureError,
  get,
  list,
  put,
  saved,
  status,
  transcribe,
} from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { rememberTranscript, transcriptFor, WakeTitles } from "./enrichment.ts";
import type { Recording } from "./spool.ts";
import { audioBytes, detail, recent, save } from "./store.ts";
import { maxInline, validAudio, validId, validItem } from "./validation.ts";

export const voice = defineFunction({
  description: "Transcribe a WAV through the voice worker.",
  id: "voice::transcribe",
  input: Schema.Struct({ audio_base64: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
});

export const storageFailure = (error: {
  readonly reason: "conflict" | "missing" | "unavailable" | "too_large";
}) => new CaptureError({ reason: error.reason });
const invalid = () => new CaptureError({ reason: "invalid" });

export const accept = (item: Item, bytes?: Buffer | Recording) =>
  Effect.gen(function* acceptCapture() {
    if (
      !validItem(item) ||
      (item.audio === "wav") !== (bytes !== undefined) ||
      (bytes !== undefined &&
        !(yield* Effect.tryPromise({
          try: async () => await validAudio(bytes),
          catch: () => new CaptureError({ reason: "unavailable" }),
        })))
    ) {
      return yield* invalid();
    }
    const result = yield* save(item, bytes).pipe(
      Effect.mapError(storageFailure)
    );
    if (result.created) {
      yield* yield* WakeTitles;
    }
    if (result.created && (yield* isObserved(saved))) {
      yield* raise(saved, { id: item.id }, { timeout: "2 seconds" }).pipe(
        Effect.catch(() =>
          Effect.logWarning("The saved capture event was not confirmed.")
        )
      );
    }
    return result;
  });

export const putLive = implement(put, ({ item, wavBase64 }) =>
  Effect.gen(function* putCapture() {
    if (wavBase64 === undefined) {
      return yield* accept(item);
    }
    if (wavBase64.length > Math.ceil(maxInline / 3) * 4) {
      return yield* new CaptureError({ reason: "too_large" });
    }
    const bytes = Buffer.from(wavBase64, "base64");
    if (bytes.length > maxInline || bytes.toString("base64") !== wavBase64) {
      return yield* invalid();
    }
    return yield* accept(item, bytes);
  })
);

export const getLive = implement(get, ({ id }) =>
  validId(id)
    ? detail(id).pipe(Effect.mapError(storageFailure))
    : Effect.fail(invalid())
);

export const listLive = implement(list, () =>
  recent().pipe(Effect.mapError(storageFailure))
);

export const statusLive = implement(status, () =>
  Effect.succeed({ protocol: 1, voice: voice.id })
);

export const savedLive = implement(saved, (event) => Effect.succeed(event));

export const transcribeLive = implement(transcribe, ({ id }) =>
  Effect.gen(function* transcribeCapture() {
    if (!validId(id)) {
      return yield* invalid();
    }
    const existing = yield* transcriptFor(id);
    if (existing !== undefined) {
      return { text: existing };
    }
    const bytes = yield* audioBytes(id).pipe(Effect.mapError(storageFailure));
    if (bytes.length > maxInline) {
      return yield* new CaptureError({ reason: "too_large" });
    }
    const result = yield* call(
      voice,
      { audio_base64: Buffer.from(bytes).toString("base64") },
      { timeout: "300 seconds" }
    ).pipe(
      Effect.mapError(() => new CaptureError({ reason: "voice_unavailable" }))
    );
    // Silence is a valid reply. Keep it retryable without replacing the caption title.
    if (!result.text.trim()) {
      return result;
    }
    return { text: yield* rememberTranscript(id, result.text) };
  })
);
