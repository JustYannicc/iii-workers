// Text for speech that is still being said, from a model that only reads whole sentences: what was
// said so far is read again each time enough was added. Each reading replaces the one before it,
// and the one after the sound ended is the final text.
import { Deferred, Effect, Schema, Stream } from "effect";

/** 16-bit mono sound. */
const BYTES_PER_SAMPLE = 2;
/** Pieces of sound kept while a reading runs; more hold the caller back. */
const WAITING = 256;
/** Sound that never had a word is not read again, but for its end, where a word may have begun. */
const WORDLESS_SECONDS = 2;
/** The model says a word begins up to a third of a second before it does. */
const EARLY_SECONDS = 0.4;

const Word = Schema.Struct({
  start_secs: Schema.Finite,
  text: Schema.String,
});

/** One reading of the sound whose text is not settled yet (python/run.py's `follow`). */
export const Reading = Schema.Struct({
  /** The text of the pieces that are closed: nothing said later changes it. */
  settled: Schema.String,
  /** Where the open piece starts; the next reading begins there. */
  settled_samples: Schema.Int,
  text: Schema.String,
  transcription_ms: Schema.Finite,
  /** The words of `text`, and when each begins in the open piece. */
  words: Schema.Array(Word),
});

export interface Growing<E, R> {
  readonly rate: number;
  /** New speech to wait for before reading again. */
  readonly seconds: number;
  readonly read: (pcm: Buffer) => Effect.Effect<typeof Reading.Type, E, R>;
  /** The text so far, in place of the one before. */
  readonly tell: (text: string) => Effect.Effect<unknown>;
  /** `text` is settled now: what was said in the first `until` seconds. */
  readonly settle: (text: string, until: number) => Effect.Effect<unknown>;
}

/** What is known of the open sound. */
interface Open {
  /** The words last read in it. */
  readonly words: readonly (typeof Word.Type)[];
  /**
   * A word began just before the cut that opened this sound, so it may be in here although nothing
   * was read: all of the sound is read again, until a word is or the next cut comes.
   */
  readonly atCut: boolean;
  /** Two readings heard words here, so it was no noise that sounds like one. */
  readonly sure: boolean;
  /** Its text now. */
  readonly text: string;
}
const NOTHING: Open = { atCut: false, sure: false, text: "", words: [] };

const joined = (...parts: readonly string[]) =>
  parts.filter((part) => part !== "").join(" ");

/** The model ends every reading like a sentence; one that goes on has no end yet. */
const unfinished = (text: string) => text.replace(/[.!?…]+$/u, "");

const textOf = ({ sure, words }: Pick<Open, "sure" | "words">) =>
  sure ? joined(...words.map((word) => word.text)) : "";

/**
 * What a reading closes, and what is known of the open sound after it. The model can read nothing
 * where it read a word before, once a pause follows the word. It was said, so it stays, on the
 * side of the cut where it began.
 */
const after = (reading: typeof Reading.Type, before: Open, rate: number) => {
  const cut = reading.settled_samples / rate;
  const { sure } = before;
  const inClosed = before.words.filter((word) => word.start_secs < cut);
  const inOpen = before.words
    .filter((word) => word.start_secs >= cut)
    .map((word) => ({ ...word, start_secs: word.start_secs - cut }));
  const remembered = textOf({ sure, words: inClosed });
  const closed = reading.settled === "" ? remembered : reading.settled;
  const heardAgain = inOpen.length > 0;
  // A word that was just settled from memory is not looked for again, or it is said twice.
  const kept: Open = {
    atCut:
      cut === 0
        ? before.atCut
        : (reading.settled !== "" || remembered === "") &&
          inClosed.some((word) => cut - word.start_secs < EARLY_SECONDS),
    sure,
    text: textOf({ sure, words: inOpen }),
    words: inOpen,
  };
  const heard: Open = {
    atCut: false,
    sure: heardAgain,
    text: reading.text,
    words: reading.words,
  };
  return { closed, open: reading.text === "" ? kept : heard };
};

/** Follows `sound` to its end and answers the final text. */
export const growing = <E, R, E2, R2>(
  sound: Stream.Stream<Uint8Array, E2, R2>,
  { rate, read, seconds, settle, tell }: Growing<E, R>
) =>
  Effect.gen(function* followSound() {
    const enough = Math.ceil(seconds * rate) * BYTES_PER_SAMPLE;
    const wordless = WORDLESS_SECONDS * rate * BYTES_PER_SAMPLE;
    let bytes = 0;
    let settled = "";
    let known = NOTHING;
    let shown = "";
    /** Sound whose text is not settled, and how much of it was in no reading. */
    let open: Buffer = Buffer.alloc(0);
    let unread = 0;
    let readings = 0;
    let transcriptionMs = 0;
    /** The sound broke off: what is still to be read is nobody's any more. */
    const broken = yield* Deferred.make<never, E2>();
    const soFar = () => joined(settled, known.text);
    const readAgain = Effect.gen(function* readOpenSound() {
      const whole = open.length - (open.length % BYTES_PER_SAMPLE);
      const reading = yield* read(open.subarray(0, whole));
      const { closed, open: rest } = after(reading, known, rate);
      const cut = reading.settled_samples * BYTES_PER_SAMPLE;
      const wordlessUntil =
        rest.words.length === 0 && !rest.atCut ? whole - wordless : 0;
      known = rest;
      open = open.subarray(Math.max(cut, wordlessUntil));
      unread = 0;
      readings += 1;
      transcriptionMs += reading.transcription_ms;
      if (closed !== "") {
        settled = joined(settled, closed);
        yield* settle(settled, (bytes - open.length) / BYTES_PER_SAMPLE / rate);
      }
    });
    const hearAll = sound.pipe(
      Stream.tapError((failure) => Deferred.fail(broken, failure)),
      Stream.buffer({ capacity: WAITING }),
      Stream.runForEachArray((pieces) =>
        Effect.gen(function* hearPieces() {
          const added = Buffer.concat(pieces);
          bytes += added.length;
          unread += added.length;
          open = Buffer.concat([open, added]);
          if (unread < enough) {
            return;
          }
          yield* readAgain;
          const text = unfinished(soFar());
          if (text !== "" && text !== shown) {
            shown = text;
            yield* tell(text);
          }
        })
      )
    );
    const lastReading = Effect.suspend(() =>
      unread >= BYTES_PER_SAMPLE ? readAgain : Effect.void
    );
    yield* hearAll.pipe(
      Effect.raceFirst(Deferred.await(broken)),
      Effect.andThen(lastReading)
    );
    return {
      readings,
      seconds: Math.floor(bytes / BYTES_PER_SAMPLE) / rate,
      text: soFar(),
      transcriptionMs,
    };
  });
