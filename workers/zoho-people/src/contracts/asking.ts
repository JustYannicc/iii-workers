// What every function that asks the person shares: its failures, its line, and the calls it
// refuses whatever the person says. approval-gate holds a call before this worker sees it, so the
// person may be asked about one that will be refused: its line then says that instead.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { Failure } from "../shapes.ts";
import { fieldName, isShown } from "../words.ts";

const WHY = {
  not_found: "was not found, or Zoho did not say enough to tell",
  reads_otherwise: "reads otherwise than this call says",
  somebody_elses:
    "is somebody else's, where this call says it is the person's own",
} as const;

/** What a call names by an id, which is read again before anything changes. */
const What = Schema.Literals([
  "attendance entry",
  "job",
  "leave type",
  "on-duty type",
  "permission type",
  "project",
  "request",
  "time log",
  "timesheet",
]);

/**
 * A call the person approved names something other than what Zoho People has there now. Nothing was
 * changed.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "not_found",
      "reads_otherwise",
      "somebody_elses",
    ]).annotate({
      description:
        "reads_otherwise: its name, days, times or employee are not the ones given. not_found: nothing by that id, or Zoho left out what would tell. somebody_elses: no employee_name was given, and it is not the person's own.",
    }),
    what: What,
  }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${WHY[this.reason]}. Read it again and ask with what it says now.`;
  }
}

export const AskFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

const ASKS = "It runs only after the person approves exactly this call.";

/** What is wrong with a call that no approval helps, or undefined for one that may run. */
export type Wrong<I> = (input: I) => string | undefined;

const Rest = Schema.Record(Schema.String, Schema.Unknown);
type Fields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
/** A struct as an input: its fields are read to name one it does not take. */
export type Fielded<I> = Schema.Codec<I, unknown> & { readonly fields: Fields };
/** What a caller gave, by name. */
type Given = typeof Rest.Type;

/** What the engine itself puts beside what a caller sent. */
const ENGINES = "_caller_worker_id";

/**
 * Names a field the function does not take. A struct alone drops it in silence, and the call would
 * then do something else than its caller, and the person, were told.
 */
const otherField = (fields: Fields, given: Given): string | undefined => {
  const other = Object.keys(given).find(
    (name) => !Object.hasOwn(fields, name) && name !== ENGINES
  );
  return other === undefined
    ? undefined
    : `it takes no field ${fieldName(other)}, only ${Object.keys(fields).join(", ")}`;
};

/** The same fields, keeping any others beside them. */
const open = <F extends Fields>(fields: F) =>
  Schema.StructWithRest(Schema.Struct(fields), [Rest]);

/** An input that refuses a field it does not take, by its name. */
export const closed = <I>(input: Fielded<I>) =>
  open(input.fields)
    .check(
      Schema.makeFilter(
        (given: Given) => otherField(input.fields, given) ?? true
      )
    )
    .pipe(Schema.decodeTo(input));

/** Refuses an edit whose every field only names the thing. */
export const changesNothing = (
  given: readonly string[],
  naming: readonly string[]
) =>
  given.every((field) => naming.includes(field) || field === ENGINES)
    ? "it changes nothing: give a field to change"
    : undefined;

const TOO_LONG =
  "the person could not read all of what and whom it names in the 256 characters they are shown";

interface Asks<I, O, E> {
  readonly description: string;
  readonly error: WireSchema<E>;
  readonly id: string;
  readonly input: Fielded<I>;
  /** What the person approving it reads. */
  readonly line: (input: I) => string;
  readonly output: WireSchema<O>;
  /** What a person calls it. */
  readonly title: string;
}

/** The input with whatever else the caller gave, which the line then names. */
const asGiven = <I>(input: Fielded<I>) =>
  open(input.fields).pipe(Schema.refine(Schema.is(Schema.toType(input))));

/** The function that writes the line approval-gate shows beside a held call. */
const lineOf = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  line: (input: I) => string,
  whyNot?: (input: I) => string | undefined
) => Object.assign(describeContract(contract, whyNot), { line });

/**
 * A function that sends and asks first, and the one that writes its line for the person. `wrong`
 * refuses a call whatever the person says, and so does a line longer than they are shown.
 */
export const asking = <I extends Given, O, E>({
  helps = "name less at once",
  line,
  wrong,
  ...spec
}: Asks<I, O, E> & {
  /** What to do about a call that is too long for its line. */
  readonly helps?: string;
  readonly wrong?: Wrong<I>;
}) => {
  const whyNot = (input: I) =>
    wrong?.(input) ??
    (isShown(line(input)) ? undefined : `${TOO_LONG}: ${helps}`);
  const contract = defineFunction<I, O, E>({
    ...spec,
    approvalDescribe: describeId(spec),
    description: `${spec.description} ${ASKS}`,
    input: closed(spec.input).pipe(
      Schema.check(Schema.makeFilter((input: I) => whyNot(input) ?? true))
    ),
    onBehalf: "sends",
  });
  // It takes every call, one that will be refused too: the person may be asked about it.
  const whyRefused = (input: I) =>
    otherField(spec.input.fields, input) ?? whyNot(input);
  return {
    contract,
    describe: lineOf(
      { ...contract, input: asGiven(spec.input) },
      (input) => {
        const why = whyRefused(input);
        return why === undefined ? line(input) : `This will be refused: ${why}`;
      },
      whyRefused
    ),
  };
};

/** A function that cannot act: the mark of what it would be, and why it refuses every call. */
export const refused = <I extends Given, O, E>({
  line,
  ...spec
}: Asks<I, O, E> & {
  readonly onBehalf: "administers" | "sends";
  readonly refuses: string;
}) => {
  const contract = defineFunction<I, O, E>({
    ...spec,
    approvalDescribe: describeId(spec),
    input: takesOnly(spec.input),
  });
  return {
    contract,
    // It takes every call, as the one above, and says which field the function does not.
    describe: lineOf({ ...contract, input: asGiven(spec.input) }, (input) => {
      const why = otherField(spec.input.fields, input);
      return why === undefined ? line(input) : `This will be refused: ${why}`;
    }),
  };
};
