import { randomUUID } from "node:crypto";

import { Clock, Context, Effect, Layer, Queue, Result, Schema } from "effect";
import { call, defineFunction, implement, sayingChanges } from "iii-effect";

import { CaptureError, isPending, transcribe } from "./contracts.ts";
import type { TranscriptionStatus } from "./contracts.ts";
import {
  rememberTranscript,
  transcriptFor,
  voiceRecord,
} from "./enrichment.ts";
import { derivedText } from "./history.ts";
import { pieces } from "./pieces.ts";
import { removeObject } from "./store-objects.ts";
import { keysOf, requested } from "./store-record.ts";
import type { CaptureRecord, Transcription } from "./store-record.ts";
import { enrich, listRefs } from "./store-state.ts";
import { audioBytes, StoreBucket } from "./store.ts";
import { maxInline, validId } from "./validation.ts";
import { pcmOf } from "./wav.ts";
import { heardWords, timed } from "./words.ts";
import type { TimedWord } from "./words.ts";

export const voice = defineFunction({
  description: "Transcribe a WAV through the voice worker.",
  id: "voice::transcribe",
  input: Schema.Struct({ audio_base64: Schema.String }),
  output: Schema.Struct({
    segments: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          end_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
          start_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
          text: Schema.String,
        })
      )
    ),
    text: Schema.String,
  }),
});

export const doctor = defineFunction({
  description: "Check the active file recognizer before reading a recording.",
  id: "voice::doctor",
  input: Schema.Struct({}),
  output: Schema.Struct({
    stt: Schema.Struct({
      backend: Schema.String,
      installed: Schema.Boolean,
      problem: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  }),
});

export const WakeTranscription = Context.Reference<Effect.Effect<void>>(
  "capture/WakeTranscription",
  { defaultValue: () => Effect.void }
);

const MAX_FAILURES = 3;
const LEASE_MS = 7 * 60_000;
const unavailable = new CaptureError({ reason: "unavailable" });
// Voice downloads no model by itself. Behind the router it always says that one is installed, and
// names what is wrong, such as a provider that is away, in `problem`.
const modelAvailable = call(doctor, {}, { timeout: "15 seconds" }).pipe(
  sayingChanges("checking Voice readiness", { say: "kind" }),
  Effect.map(
    ({ stt }) =>
      stt.backend !== "off" && stt.installed && !(stt.problem ?? "").trim()
  ),
  Effect.option
);
const ready = modelAvailable.pipe(
  Effect.map((result) => result._tag === "Some" && result.value)
);

/** Voice's refusals that pass once a model or its worker is there; none is about the recording. */
const NOT_THERE = [
  "listening_off",
  "model_missing",
  "worker_away",
  "worker_missing",
];

const updateAttempt = (id: string, lease: string, job: Transcription) =>
  Effect.gen(function* update() {
    for (let i = 0; i < 3; i += 1) {
      const record = yield* voiceRecord(id);
      if (record.transcription?.lease !== lease) {
        return;
      }
      if (yield* enrich(record, { ...record, transcription: job })) {
        return;
      }
    }
    return yield* unavailable;
  });

/** What Voice hears in the whole recording, one piece after the other, while the lease holds. */
const hear = (
  bytes: Uint8Array,
  id: string,
  lease: string,
  running: Transcription
) =>
  Effect.gen(function* hearRecording() {
    const pcm = bytes.byteLength > maxInline ? pcmOf(bytes) : undefined;
    const files = pcm ? pieces(pcm, maxInline) : [Buffer.from(bytes)];
    const heard: string[] = [];
    let words: TimedWord[] | undefined = [];
    let offset = 0;
    for (const file of files) {
      if (offset > 0) {
        const now = yield* Clock.currentTimeMillis;
        yield* updateAttempt(id, lease, { ...running, nextAt: now + LEASE_MS });
        if ((yield* voiceRecord(id)).transcription?.lease !== lease) {
          return { text: "", words: [] };
        }
      }
      const { segments = [], text } = yield* call(
        voice,
        { audio_base64: file.toString("base64") },
        { timeout: "300 seconds" }
      );
      if (text.trim() !== "") {
        heard.push(text.trim());
        // Voice's dictionary may have changed the text after the words were timed.
        const times = timed(text, heardWords(segments, offset));
        words = words && times.length > 0 ? [...words, ...times] : undefined;
      }
      offset += pcm ? (file.length - 44) / (pcm.rate * pcm.frame) : 0;
    }
    return { text: heard.join(" "), words: words ?? [] };
  });

/** Settle a save that failed but may have reached the index: keep what it points at, drop the rest. */
const afterUncertainSave = (
  id: string,
  lease: string,
  text: string,
  words: readonly TimedWord[]
) =>
  Effect.gen(function* settleSave() {
    const current = yield* voiceRecord(id);
    // Clean-up may already have moved the transcript on, so ask for every file the record uses.
    const used = new Set(keysOf(current));
    const { ref } = derivedText(`${id}/${lease}`, "transcript", text);
    if (used.has(ref.key)) {
      return text;
    }
    if (current.transcription?.lease === lease) {
      return "";
    }
    const mine = [ref.key];
    if (words.length > 0) {
      mine.push(
        derivedText(`${id}/${lease}`, "words", JSON.stringify(words)).ref.key
      );
    }
    const unused = mine.filter((key) => !used.has(key));
    const bucket = yield* StoreBucket;
    yield* Effect.forEach(
      unused,
      (key) =>
        removeObject(bucket, key).pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not remove an unreferenced transcript.")
          )
        ),
      { discard: true }
    );
    return "";
  });

const attempt = (record: CaptureRecord, job: Transcription) =>
  Effect.gen(function* runAttempt() {
    const lease = randomUUID();
    const now = yield* Clock.currentTimeMillis;
    const running: Transcription = {
      status: "running",
      // Reserve the attempt before work starts so even a worker crash is bounded.
      failures: job.failures + 1,
      lease,
      nextAt: now + LEASE_MS,
    };
    if (!(yield* enrich(record, { ...record, transcription: running }))) {
      return "";
    }
    const { id } = record;
    const fail = (
      reason: "silent" | "voice_error" | "unreadable" | "waiting"
    ) =>
      Effect.gen(function* retry() {
        const failures = reason === "waiting" ? job.failures : running.failures;
        const status =
          reason === "waiting" || failures >= MAX_FAILURES
            ? reason
            : "retrying";
        yield* updateAttempt(id, lease, {
          failures,
          status,
          nextAt:
            reason === "waiting"
              ? 0
              : (yield* Clock.currentTimeMillis) + 60_000 * failures,
        });
        return "";
      });
    const bytes = yield* audioBytes(id).pipe(
      sayingChanges("reading a recording for transcription", { say: "kind" }),
      Effect.option
    );
    if (bytes._tag === "None") {
      return yield* fail("unreadable");
    }
    if ((yield* voiceRecord(id)).transcription?.lease !== lease) {
      return "";
    }
    const answer = yield* hear(bytes.value, id, lease, running).pipe(
      sayingChanges("transcribing a recording", { say: "kind" }),
      Effect.result
    );
    if (Result.isFailure(answer)) {
      // Only the index can fail between pieces; Voice itself fails as CallFailed.
      if (answer.failure._tag !== "CallFailed") {
        return yield* fail("unreadable");
      }
      const { code, message } = answer.failure;
      if (
        code === "function_not_found" ||
        NOT_THERE.some((reason) => message.includes(reason))
      ) {
        return yield* fail("waiting");
      }
      if (code !== "invocation_stopped" && code !== "TIMEOUT") {
        const after = yield* modelAvailable;
        if (after._tag === "Some" && !after.value) {
          return yield* fail("waiting");
        }
      }
      return yield* fail("voice_error");
    }
    const { text, words } = answer.success;
    if (!text.trim()) {
      return yield* fail("silent");
    }
    if ((yield* voiceRecord(id)).transcription?.lease !== lease) {
      return "";
    }
    const saved = yield* rememberTranscript(id, text, lease, words).pipe(
      sayingChanges("saving a transcript", { say: "kind" }),
      Effect.result
    );
    if (Result.isSuccess(saved)) {
      return saved.success;
    }

    // The state write may have succeeded despite a timeout. End this lease
    // first so a delayed write cannot publish a file we are about to remove.
    yield* fail("unreadable");
    return yield* afterUncertainSave(id, lease, text, words);
  });

const waiting: TranscriptionStatus = "waiting";
const runOne = (
  record: CaptureRecord,
  job: Transcription,
  available: boolean
) =>
  Effect.gen(function* transcribeOne() {
    if (job.failures >= MAX_FAILURES) {
      yield* enrich(record, {
        ...record,
        transcription: {
          status: "voice_error",
          failures: job.failures,
          nextAt: 0,
        },
      });
      return "";
    }
    if (!available) {
      if (job.status !== "waiting") {
        yield* enrich(record, {
          ...record,
          transcription: { status: waiting, failures: job.failures, nextAt: 0 },
        });
      }
      return "";
    }
    return yield* attempt(record, job);
  });

export const fillTranscripts = Effect.gen(function* drainTranscripts() {
  const now = yield* Clock.currentTimeMillis;
  const records = (yield* listRefs).filter(
    ({ transcription: job, transcript, wav }) =>
      wav !== null &&
      !transcript &&
      job !== undefined &&
      isPending(job.status) &&
      job.nextAt <= now
  );
  if (!records.length) {
    return;
  }
  const available = yield* ready;
  for (const record of records) {
    if (record.transcription) {
      yield* runOne(record, record.transcription, available).pipe(
        Effect.catch(() =>
          Effect.logWarning("A transcription is still pending.")
        )
      );
    }
  }
});

export const transcribeLive = implement(transcribe, ({ id, action }) =>
  Effect.gen(function* transcribeCapture() {
    if (!validId(id)) {
      return yield* new CaptureError({ reason: "invalid" });
    }
    for (let i = 0; i < 3; i += 1) {
      const record = yield* voiceRecord(id);
      if (record.transcript) {
        return { text: (yield* transcriptFor(id)) ?? "" };
      }
      const { transcription: job, ...original } = record;
      if (action === "cancel") {
        if (
          !job ||
          !isPending(job.status) ||
          (yield* enrich(record, original))
        ) {
          return { text: "" };
        }
        continue;
      }
      if (!record.wav) {
        return yield* new CaptureError({ reason: "missing" });
      }
      if (
        job &&
        isPending(job.status) &&
        (action === "queue" || job.status === "running")
      ) {
        return { text: "", transcription: job.status };
      }
      const next = job && isPending(job.status) ? job : requested;
      const queued = { ...record, transcription: next };
      if (next !== job && !(yield* enrich(record, queued))) {
        continue;
      }
      if (action === "queue") {
        yield* yield* WakeTranscription;
        return { text: "", transcription: next.status };
      }
      return { text: yield* runOne(queued, next, yield* ready) };
    }
    return yield* unavailable;
  }).pipe(Effect.catchTag("CallFailed", () => Effect.fail(unavailable)))
);

export const transcriptionWorker = Layer.effect(
  WakeTranscription,
  Effect.gen(function* start() {
    const queue = yield* Queue.dropping<boolean>(1);
    const wake = Queue.offer(queue, true).pipe(Effect.asVoid);
    yield* wake;
    yield* Queue.take(queue).pipe(
      Effect.timeoutOption("1 minute"),
      Effect.andThen(
        fillTranscripts.pipe(
          Effect.catchCause(() =>
            Effect.logWarning("Could not finish transcription requests.")
          )
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );
    return wake;
  })
);
