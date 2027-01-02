// A function a worker writes by hand, asking as the generated ones do: it takes only the fields its
// mark lists, carries the names of what its ids stand for, and shows every field in its line. The
// worker writes the handler: the person's approval first, then `heldTo`, then the change.
import { Option, Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { JsonCodec, WireSchema } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  implementDescription,
  NeedsPersonApproval,
} from "person-approval";
import { takesOnly } from "person-approval/line";

import type { Given } from "./given.ts";
import {
  NOT_TAKEN,
  problemOf,
  refusedBecause,
  shownFor,
  shownWhole,
} from "./lines.ts";
import type { Asks } from "./marks.ts";
import { heldToNames, NotWhatWasApproved } from "./names.ts";

const texts = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
const anyOther = Schema.Record(Schema.String, Schema.Json);

/** An input that keeps a field nobody takes, for the function to refuse by its name. */
export const openInput = <Fields extends Schema.Struct.Fields>(
  fields: Fields
) => Schema.StructWithRest(Schema.Struct(fields), [anyOther]);

/** The `names` field of an input: what the things a call names are called now. */
export const namesField = <S, F, R>(mark: Asks<S, F, R>) =>
  Schema.optionalKey(
    openInput(
      Object.fromEntries(
        Object.entries(mark.asks.names).map(([key, { description }]) => [
          key,
          Schema.optionalKey(texts.annotate({ description })),
        ])
      )
    ).annotate({
      description:
        "What the things this call names are called now. The person reads them when approving, and nothing is changed when one is called otherwise.",
    })
  );

const asJson = Schema.decodeUnknownOption(Schema.JsonObject);

/** The contract, the function that says what a call would do, and the check of a call's names. */
export const askedByHand = <I, O, E, S, F, R>(
  spec: {
    readonly id: string;
    readonly description: string;
    /** Made with `openInput`, holding `names: namesField(mark)`. */
    readonly input: Schema.Codec<I, unknown>;
    readonly output: WireSchema<O>;
    readonly error: WireSchema<E>;
    readonly createsLinkedItem?: true;
    /** What a person calls it. */
    readonly title: string;
  },
  mark: Asks<S, F, R>
) => {
  const wire: JsonCodec<I> = Schema.toCodecJson(spec.input);
  const encode = Schema.encodeOption(wire);
  const fits = Schema.decodeUnknownOption(wire);
  const given = (call: I) =>
    encode(call).pipe(
      Option.flatMap(asJson),
      Option.getOrElse((): Given => ({}))
    );
  const contract = defineFunction({
    title: spec.title,
    approvalDescribe: describeId(spec),
    createsLinkedItem: spec.createsLinkedItem,
    description: `${spec.description} Runs only once the person approved exactly this call.`,
    error: Schema.Union([spec.error, NotWhatWasApproved, NeedsPersonApproval]),
    id: spec.id,
    // Checked as it was sent: once read, a part that takes certain fields has lost any other.
    input: takesOnly(spec.input).check(
      Schema.makeFilter(
        (call: I) => problemOf(mark, given(call)) ?? true,
        shownWhole(mark)
      )
    ),
    onBehalf: mark.mark,
    output: spec.output,
  });
  const whyRefused = (call: Given) =>
    Option.match(fits(call), {
      onNone: () => NOT_TAKEN,
      // Of the call as it was sent: the function's input refuses a field too many at any depth.
      onSome: () => problemOf(mark, call),
    });
  const line = describeContract(
    defineFunction({
      description: spec.description,
      id: spec.id,
      input: Schema.JsonObject,
      output: spec.output,
    }),
    whyRefused
  );
  const shown = (call: Given) =>
    Option.match(fits(call), {
      onNone: () => refusedBecause(NOT_TAKEN),
      onSome: () => shownFor(mark, call),
    });
  return {
    contract,
    describe: implementDescription(line, shown),
    /** Fails unless every name the call carries is what Atlassian says now. */
    heldTo: (call: I, at: S) => heldToNames(mark.asks.names, given(call), at),
    line,
    shown,
  };
};
