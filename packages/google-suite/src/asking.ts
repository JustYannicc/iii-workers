// The contracts of what the Google workers change: `change` for what runs, `asking` for what reaches
// others and waits for the person's approval, `refused` for what cannot act yet. Each refuses a field
// it does not take, by name: a struct alone drops it, and the call would then do something else than
// its caller, and the person approving it, were told.
import { Effect, Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { writes } from "./marks.ts";
import { fieldName, isShown } from "./words.ts";

/** A call the person approved names something Google has otherwise now. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    what: Schema.String.annotate({
      description: "What reads otherwise, such as the document's title.",
    }),
  }
) {
  override get message() {
    return `Nothing was changed: ${this.what} is not what this call says. Read it again and ask with what it says now.`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (what: string, holds: boolean) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ what }));

const Rest = Schema.Record(Schema.String, Schema.Unknown);
type Given = typeof Rest.Type;
type Fields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
/** A struct as an input: its fields are read to name one it does not take. */
export type Fielded<I> = Schema.Codec<I, unknown> & { readonly fields: Fields };

/** What the engine itself puts beside what a caller sent. */
const ENGINES = "_caller_worker_id";

const otherField = (fields: Fields, given: Given): string | undefined => {
  const other = Object.keys(given).find(
    (name) => !Object.hasOwn(fields, name) && name !== ENGINES
  );
  return other === undefined
    ? undefined
    : `it takes no field ${fieldName(other)}, only ${Object.keys(fields).join(", ")}`;
};

/** The same fields, keeping any others beside them. */
const open = (fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [Rest]);

/** An input, or a part of one, that refuses a field it does not take, by its name. */
export const closed = <I>(input: Fielded<I>) =>
  open(input.fields)
    .check(
      Schema.makeFilter(
        (given: Given) => otherField(input.fields, given) ?? true
      )
    )
    .pipe(Schema.decodeTo(input));

interface Spec<I, O, E> {
  readonly description: string;
  readonly error: WireSchema<E>;
  readonly id: string;
  readonly input: Fielded<I>;
  readonly output: WireSchema<O>;
}

/** Why an edit loses nothing for good (`keeps`): Google's version history has the file before it. */
export const IN_HISTORY =
  "The file's version history keeps how it was before, and a person who may edit the file can restore that version there.";

/** Why moving a file to the trash loses nothing for good, where the same function takes it out. */
export const IN_TRASH =
  "Drive's trash keeps the file for 30 days unless somebody empties it, and the same function takes it out again with restore.";

/** A change of the person's own things, or one that can be taken back: it runs without asking. */
export const change = <I extends object, O, E>(
  spec: Spec<I, O, E> & {
    /** That it acts on who calls it, and why (`callerBound`). */
    readonly callerBound?: FunctionSpec<I, O, E>["callerBound"];
    /** Why nothing is lost for good, for one that sounds like a deletion. */
    readonly keeps?: string;
    /** Why it cannot act yet, for one that would run once it is built. */
    readonly refuses?: string;
  }
) =>
  defineFunction<I, O, E>({
    ...writes,
    ...spec,
    input: closed(spec.input),
    onBehalf: "nobody_else",
  });

/** The function that writes the line approval-gate shows beside a held call. */
const describing = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  line: (input: I) => string
) => Object.assign(describeContract(contract), { line });

const TOO_LONG =
  "the person could not read all of what and whom it names in the 256 characters they are shown";

type Asks<I, O, E> = Spec<I, O, E> & {
  /** What to do instead of a call whose line does not fit, for the message that refuses it. */
  readonly instead?: (input: I) => string | undefined;
  /** What the person approving it reads. */
  readonly line: (input: I) => string;
};

/**
 * A function that reaches others and asks first, and the one that writes its line for the person. A
 * line longer than they are shown refuses the call whatever they say, and says so.
 */
export const asking = <I extends Given, O, E>({
  instead,
  line,
  ...spec
}: Asks<I, O, E>) => {
  const whyNot = (input: I) => {
    if (isShown(line(input))) {
      return;
    }
    const other = instead?.(input);
    return other === undefined ? TOO_LONG : `${TOO_LONG}: ${other}`;
  };
  const contract = defineFunction<
    I,
    O,
    E | NeedsPersonApproval | NotWhatWasApproved
  >({
    ...writes,
    ...spec,
    approvalDescribe: describeId(spec),
    description: `${spec.description} It runs only after the person approves exactly this call.`,
    error: Schema.Union([spec.error, NeedsPersonApproval, NotWhatWasApproved]),
    input: closed(spec.input).pipe(
      Schema.check(Schema.makeFilter((input: I) => whyNot(input) ?? true))
    ),
    onBehalf: "sends",
  });
  // It takes every call, one that will be refused too: the person may be asked about it.
  const asGiven = open(spec.input.fields).pipe(
    Schema.refine(Schema.is(Schema.toType(spec.input)))
  );
  return {
    contract,
    describe: describing({ ...contract, input: asGiven }, (input) => {
      const why = otherField(spec.input.fields, input) ?? whyNot(input);
      return why === undefined ? line(input) : `This will be refused: ${why}`;
    }),
  };
};

/** A function that cannot act yet, with the mark of what it would be and why it refuses. */
export const refused = <I extends object, O, E>({
  line,
  ...spec
}: Asks<I, O, E> & {
  readonly onBehalf: "administers" | "sends";
  readonly refuses: string;
}) => {
  const contract = defineFunction<I, O, E | NeedsPersonApproval>({
    ...writes,
    ...spec,
    approvalDescribe: describeId(spec),
    error: Schema.Union([spec.error, NeedsPersonApproval]),
    input: closed(spec.input),
  });
  return { contract, describe: describing(contract, line) };
};
