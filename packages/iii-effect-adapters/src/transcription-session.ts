// A caller supplies both ends that the handler uses. Keep the invocation open until the last
// result has been written: the SDK cancels an input still being read when its handler returns.
import { Effect, Result, Schema, Stream } from "effect";
import type { Scope } from "effect";
import { Base64 } from "effect/encoding";

import { IIIOutputStream } from "./router-wire.ts";
import { IIIStream } from "./stream.ts";

export const ProfileId = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_.-]{1,64}$/u)
);

export const SessionInput = Schema.Struct({
  audio: IIIStream.annotate({
    description: "One JSON message per audio packet, then stop.",
  }),
  cleanup: Schema.optionalKey(ProfileId),
  format: Schema.Literals(["pcm16", "opus"]),
  language: Schema.Literals(["en", "de"]),
  sample_rate: Schema.Literals([16_000, 24_000]),
  writer_ref: IIIOutputStream,
});
type Input = typeof SessionInput.Type;
type Options = Omit<Input, "audio" | "writer_ref">;

const Sequence = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const Packet = Schema.Union([
  Schema.Struct({
    audio_base64: Schema.NonEmptyString.check(Schema.isMaxLength(12_800)),
    kind: Schema.Literal("audio"),
    seq: Sequence,
  }),
  Schema.Struct({ kind: Schema.Literal("stop"), seq: Sequence }),
]);
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Packet), {
  onExcessProperty: "error",
});

const MAX_TEXT = 100_000;
export const Update = Schema.Struct({
  kind: Schema.Literals(["partial", "final", "closed"]),
  segment: Sequence,
  text: Schema.String.check(Schema.isMaxLength(MAX_TEXT)),
});

export class TranscriptionFailed extends Schema.TaggedError<TranscriptionFailed>()(
  "TranscriptionFailed",
  {
    reason: Schema.Literals([
      "invalid_audio",
      "unknown_profile",
      "sequence",
      "incomplete",
      "limit",
      "provider",
      "transport",
      "timeout",
    ]),
  }
) {}
const failure = (reason: TranscriptionFailed["reason"]) =>
  new TranscriptionFailed({ reason });

type Operation<A> = Effect.Effect<A, TranscriptionFailed>;

export interface Recognizer {
  /** One raw mono Opus packet to mono PCM16LE at the requested rate, with state local to this call. */
  readonly decodeOpus?: (packet: Uint8Array) => Operation<Uint8Array>;
  /** Whole tentative text, or a stable prefix ending at an absolute, exclusive sample offset. */
  readonly push?: (
    pcm: Uint8Array
  ) => Operation<
    { readonly text: string; readonly through?: number } | undefined
  >;
  /** Transcribe just the uncommitted PCM, including samples that never produced a partial. */
  readonly finish: (pcm: Uint8Array) => Operation<string>;
}

export interface Session {
  readonly open: (
    request: Pick<Input, "format" | "language" | "sample_rate">
  ) => Effect.Effect<Recognizer, TranscriptionFailed, Scope.Scope>;
  /** Apply the dictionary once to the combined text, before any optional clean-up. */
  readonly clean: (
    text: string,
    language: Input["language"],
    profile: string | undefined
  ) => Operation<string>;
}

const pcmOf = (input: Options, recognizer: Recognizer, encoded: string) =>
  Effect.gen(function* pcmOfPacket() {
    const decoded = Base64.decode(encoded);
    if (
      Result.isFailure(decoded) ||
      Base64.encode(decoded.success) !== encoded
    ) {
      return yield* failure("invalid_audio");
    }
    const bytes = decoded.success;
    if (input.format === "pcm16") {
      return bytes;
    }
    if (!recognizer.decodeOpus || bytes.length > 1275) {
      return yield* failure("invalid_audio");
    }
    return yield* recognizer.decodeOpus(bytes);
  });

type Frame =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "binary"; readonly value: Uint8Array };

const packetsOf = (frames: Stream.Stream<Frame, TranscriptionFailed>) =>
  frames.pipe(
    Stream.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Stream.fail(failure("timeout")),
    }),
    Stream.mapEffect((frame) => {
      if (frame.type !== "text" || frame.value.length > 13_000) {
        return Effect.fail(failure("invalid_audio"));
      }
      return decode(frame.value).pipe(
        Effect.mapError(() => failure("invalid_audio"))
      );
    })
  );

const send = (input: Input, update: typeof Update.Type) =>
  Effect.tryPromise({
    catch: () => failure("transport"),
    try: async () => {
      await input.writer_ref.send(update);
    },
  });

/** One bounded session. Only counts go back through the call result or into an observer. */
export const transcribeSession = (input: Input, session: Session) =>
  runSession(
    input,
    session,
    Stream.unwrap(
      Effect.try({
        try: () =>
          Stream.fromAsyncIterable(input.audio.frames(), () =>
            failure("transport")
          ),
        catch: () => failure("transport"),
      })
    ),
    (update) => send(input, update)
  );

/** The same packet and update protocol for a host with its own transport. */
export const runSession = (
  input: Options,
  session: Session,
  frames: Stream.Stream<Frame, TranscriptionFailed>,
  emit: (update: typeof Update.Type) => Operation<void>
) =>
  Effect.gen(function* recognize() {
    const { format, language, sample_rate: rate } = input;
    const recognizer = yield* session.open({
      format,
      language,
      sample_rate: rate,
    });
    // Fixed storage: 30 seconds of uncommitted mono PCM16, never the whole recording.
    const tail = new Uint8Array(30 * rate * 2);
    let samples = 0;
    let committed = 0;
    let seq = 0;
    let segment = 0;
    let prefix = "";
    let stopped = false;

    yield* packetsOf(frames).pipe(
      Stream.runForEach((packet) =>
        Effect.gen(function* accept() {
          if (stopped || packet.seq !== seq) {
            return yield* failure("sequence");
          }
          if (packet.kind === "stop") {
            stopped = true;
            return;
          }
          if (seq >= 15_000) {
            return yield* failure("limit");
          }
          const pcm = yield* pcmOf(input, recognizer, packet.audio_base64);
          const count = pcm.length / 2;
          if (count === 0 || !Number.isInteger(count) || count > rate / 5) {
            return yield* failure("invalid_audio");
          }
          if (
            samples + count > rate * 300 ||
            samples + count - committed > tail.length / 2
          ) {
            return yield* failure("limit");
          }
          tail.set(pcm, (samples - committed) * 2);
          samples += count;
          seq += 1;
          if (!recognizer.push) {
            return;
          }
          const result = yield* recognizer.push(pcm);
          if (!result) {
            return;
          }
          const { text, through } = result;
          if (prefix.length + text.length > MAX_TEXT) {
            return yield* failure("limit");
          }
          if (through === undefined) {
            yield* emit({ kind: "partial", segment, text });
            return;
          }
          if (
            !Number.isInteger(through) ||
            through <= committed ||
            through > samples
          ) {
            return yield* failure("provider");
          }
          tail.copyWithin(
            0,
            (through - committed) * 2,
            (samples - committed) * 2
          );
          tail.fill(0, (samples - through) * 2, (samples - committed) * 2);
          committed = through;
          prefix += text;
          yield* emit({ kind: "final", segment, text });
          segment += 1;
        })
      )
    );
    if (!stopped || samples === 0) {
      return yield* failure("incomplete");
    }
    if (samples > committed) {
      const text = yield* recognizer.finish(
        tail.slice(0, (samples - committed) * 2)
      );
      if (prefix.length + text.length > MAX_TEXT) {
        return yield* failure("limit");
      }
      prefix += text;
      yield* emit({ kind: "final", segment, text });
      segment += 1;
    }
    const cleaned = yield* session.clean(prefix, language, input.cleanup);
    if (cleaned.length > MAX_TEXT) {
      return yield* failure("limit");
    }
    yield* emit({ kind: "closed", segment, text: cleaned });
    return { samples, segments: segment };
  }).pipe(
    Effect.timeout("6 minutes"),
    Effect.catchTag("TimeoutError", () => Effect.fail(failure("timeout"))),
    Effect.scoped
  );
