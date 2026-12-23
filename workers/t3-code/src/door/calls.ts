// Everything T3 Code may ask of iii, and nothing else. Whoever is in T3 Code's machine can send
// anything here, in anybody's name: every agent there has all rights on it. So this list is the
// wall, and a call on it keeps to these rules:
//
// - It never takes the name of a function, a worker or a tool. This worker decides what runs.
// - A field it does not know is refused, not left out: the sender meant something by it.
// - What it hands to iii is marked as coming from T3 Code (`origin.ts`), and never counts as a
//   person's own word: nothing here answers an approval or a question of iii's.
import { Effect, Schema } from "effect";
import type { IIIWorker } from "iii-effect";

/** Refused because of what was asked; `why` is for the caller's log, and says nothing of iii. */
export class DoorRefused extends Schema.TaggedError<DoorRefused>()(
  "DoorRefused",
  {
    why: Schema.Literals([
      "bad_input",
      "not_from_here",
      "not_on_the_list",
      "not_yours",
      "too_large",
      "unavailable",
    ]),
  }
) {}

export interface DoorCall {
  /** The longest input it takes, in bytes: every connection can hold one. */
  readonly longest: number;
  readonly name: string;
  /** Reads the input, does the work and writes the answer, all by the call's own schemas. */
  readonly run: (body: string) => Effect.Effect<string, DoorRefused, IIIWorker>;
}

/** One call of the list. Its input is read strictly: an unknown field refuses the whole call. */
export const doorCall = <In, Out>(spec: {
  readonly input: Schema.Codec<In, Schema.Json>;
  readonly longest: number;
  readonly name: string;
  readonly output: Schema.Codec<Out, Schema.Json>;
  readonly run: (input: In) => Effect.Effect<Out, DoorRefused, IIIWorker>;
}): DoorCall => {
  const read = Schema.decodeUnknownEffect(Schema.fromJsonString(spec.input), {
    onExcessProperty: "error",
  });
  const write = Schema.encodeEffect(Schema.fromJsonString(spec.output));
  return {
    longest: spec.longest,
    name: spec.name,
    run: (body) =>
      read(body).pipe(
        Effect.mapError(() => new DoorRefused({ why: "bad_input" })),
        Effect.flatMap(spec.run),
        Effect.flatMap((answer) => write(answer).pipe(Effect.orDie))
      ),
  };
};

/**
 * The input of a call without fields. `Schema.Struct({})` would not do: it takes any object, a list
 * and a text as well, whatever `onExcessProperty` says.
 */
const NO_FIELDS = Schema.Record(Schema.String, Schema.Never).check(
  Schema.makeFilter((given) => !Array.isArray(given))
);

/** Whether the door is open and which version of this list it speaks. */
export const hello = doorCall({
  input: NO_FIELDS,
  longest: 100,
  name: "hello",
  output: Schema.Struct({ version: Schema.Int }),
  run: () => Effect.succeed({ version: 1 }),
});

/** The whole list. A new call goes here, with its fields in the README and a test of its refusals. */
export const DOOR_CALLS: readonly DoorCall[] = [hello];
