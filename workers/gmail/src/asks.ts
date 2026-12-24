/* oxlint-disable max-classes-per-file -- how a write refuses, a few lines each. */
// How a write that runs refuses what belongs to one that asks, and how one that asks holds a call
// to what the person read. No failure says a person's words or an address: a failure ends up in
// traces, and the caller has them.
import { Effect, Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { service } from "./service.ts";
import { isWhole } from "./words.ts";
import type { Line } from "./words.ts";

const WHY = {
  spam: "Google gets a copy of mail that is moved to Spam",
} as const;

/** What a write that runs leaves to one that asks: refused before anything is changed. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  reason: Schema.Literals(["spam"]),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

const NOT_SO = {
  other_senders:
    "the mail is from other senders than this call says, or Gmail does not say from whom",
} as const;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  { reason: Schema.Literals(["other_senders"]) }
) {
  override get message() {
    return `Nothing was changed: ${NOT_SO[this.reason]}. Read it again and ask with what it says now.`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (reason: NotWhatWasApproved["reason"], holds: boolean) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason }));

/** The call names a field the function does not take. Nothing was changed. */
export class FieldNotTaken extends Schema.TaggedError<FieldNotTaken>()(
  "FieldNotTaken",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    return `Nothing was changed: ${this.function_id} does not take ${this.fields.join(", ")}. Leave it out, or use the function that takes it.`;
  }
}

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  service.Failure,
  FieldNotTaken,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** What every function that waits for the person says of it. */
export const ASKS = "It runs only after the person approves exactly this call.";

/** Refuses a call whose line would not show whole whom or what it must. */
export const showsWhole = <I>(line: (input: I) => Line) =>
  Schema.makeFilter((input: I) =>
    isWhole(line(input))
      ? true
      : "the person could not read whole, in the 256 characters they are shown, everyone and everything this names: name fewer at once"
  );
