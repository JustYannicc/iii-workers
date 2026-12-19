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
import { audioBytes, read, recent, save } from "./store.ts";
import { maxInline, validAudio, validId, validItem } from "./validation.ts";

const voice = defineFunction({
  description: "Transcribe a WAV through the voice worker.",
  id: "voice::transcribe",
  input: Schema.Struct({ audio_base64: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
});

const storageFailure = (error: {
  readonly reason: "conflict" | "missing" | "unavailable";
}) => new CaptureError({ reason: error.reason });
const invalid = () => new CaptureError({ reason: "invalid" });

export const accept = (item: Item, bytes?: Buffer) =>
  Effect.gen(function* acceptCapture() {
    if (
      !validItem(item) ||
      (item.audio === "wav") !== (bytes !== undefined) ||
      (bytes !== undefined && !validAudio(bytes))
    ) {
      return yield* invalid();
    }
    const result = yield* save(item, bytes).pipe(
      Effect.mapError(storageFailure)
    );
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
    ? read(id).pipe(Effect.mapError(storageFailure))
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
    const bytes = yield* audioBytes(id).pipe(Effect.mapError(storageFailure));
    if (bytes.length > maxInline) {
      return yield* new CaptureError({ reason: "too_large" });
    }
    return yield* call(
      voice,
      { audio_base64: Buffer.from(bytes).toString("base64") },
      { timeout: "300 seconds" }
    ).pipe(
      Effect.mapError(() => new CaptureError({ reason: "voice_unavailable" }))
    );
  })
);
