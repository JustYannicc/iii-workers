// The contracts of what the Google workers change: `change` for what runs, `asking` for what reaches
// others and waits for the person's approval, `refused` for what cannot act yet. Each refuses a field
// it does not take, and one that asks also a call whose line cannot show the person all of it
// (`person-approval/line`).
import { Effect, Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { asked, askedWithTotals, takesOnly } from "person-approval/line";
import type { ElseTotals, LineOf, Said } from "person-approval/line";

import { writes } from "./marks.ts";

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

interface Spec<I, O, E> {
  readonly description: string;
  readonly error: WireSchema<E>;
  readonly id: string;
  readonly inputNames?: FunctionSpec<I, O, E>["inputNames"];
  readonly input: Schema.Codec<I, unknown>;
  readonly output: WireSchema<O>;
  /** What a person calls it. */
  readonly title: string;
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
    input: takesOnly(spec.input),
    onBehalf: "nobody_else",
  });

interface Lined<I extends object, W extends string, T extends string> {
  readonly id: string;
  readonly input: Schema.Codec<I, unknown>;
  /** What the person approving it reads. */
  readonly line: LineOf<I>;
  /** What to do about a call whose line has no room, in the worker's own words. */
  readonly tooMuch?: Parameters<typeof asked<I, W, T>>[3];
  /** What no approval helps, in the worker's own words, for the message that refuses it. */
  readonly wrong?: Parameters<typeof asked<I, W, T>>[2];
}

/** The parts of a contract from the input that `asked` or `askedWithTotals` made with its line. */
const partsOf = <I extends object>(
  id: string,
  { described, input, line }: ReturnType<typeof asked<I>>
) => ({
  describing: <O, E>(contract: FunctionSpec<I, O, E>) =>
    Object.assign(describeContract({ ...contract, input: described }), {
      line,
    }),
  parts: { ...writes, approvalDescribe: describeId({ id }), id, input },
});

/** What a contract has of its line, and the contract of the one that writes it for the person. */
export const lined = <
  I extends object,
  const W extends string = never,
  const T extends string = never,
>({
  id,
  input,
  line,
  tooMuch,
  wrong,
}: Lined<I, W, T>) => partsOf(id, asked<I, W, T>(input, line, wrong, tooMuch));

type Asks<I extends object, O, E, W extends string, T extends string> = Lined<
  I,
  W,
  T
> &
  Spec<I, O, E>;

const asksWith = <I extends object, O, E>(
  spec: Pick<
    Spec<I, O, E>,
    "description" | "error" | "inputNames" | "output" | "title"
  >,
  { describing, parts }: ReturnType<typeof partsOf<I>>
) => {
  const contract = defineFunction<
    I,
    O,
    E | NeedsPersonApproval | NotWhatWasApproved
  >({
    ...parts,
    title: spec.title,
    inputNames: spec.inputNames,
    output: spec.output,
    description: `${spec.description} It runs only after the person approves exactly this call.`,
    error: Schema.Union([spec.error, NeedsPersonApproval, NotWhatWasApproved]),
    onBehalf: "sends",
  });
  return { contract, describe: describing(contract) };
};

/** A function that reaches others and asks first, and the one that writes its line for the person. */
export const asking = <
  I extends object,
  O,
  E,
  const W extends string = never,
  const T extends string = never,
>(
  spec: Asks<I, O, E, W, T>
) => asksWith(spec, lined<I, W, T>(spec));

/**
 * The same for one whose calls can name more than the line has room for. Its line answers with
 * `elseTotals`, and every call of it runs only once the person was shown the whole call.
 */
export const askingWithTotals = <I extends object, O, E>(
  spec: Spec<I, O, E> & { readonly line: (input: I) => ElseTotals | Said }
) => asksWith(spec, partsOf(spec.id, askedWithTotals(spec.input, spec.line)));

/** A function that cannot act yet, with the mark of what it would be and why it refuses. */
export const refused = <I extends object, O, E>({
  onBehalf,
  refuses,
  ...spec
}: Asks<I, O, E, never, never> & {
  readonly onBehalf: "administers" | "sends";
  readonly refuses: string;
}) => {
  const { describing, parts } = lined(spec);
  const contract = defineFunction<I, O, E | NeedsPersonApproval>({
    ...parts,
    title: spec.title,
    inputNames: spec.inputNames,
    description: spec.description,
    output: spec.output,
    error: Schema.Union([spec.error, NeedsPersonApproval]),
    onBehalf,
    refuses,
  });
  return { contract, describe: describing(contract) };
};
