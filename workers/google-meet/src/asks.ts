/* oxlint-disable max-classes-per-file -- how a write refuses, a few lines each. */
// How a write that runs refuses what belongs to one that asks, and how one that asks holds a call
// to what the person read. No failure says an address, a name or a meeting's code: a failure ends
// up in traces, the caller has them, and a code is enough to join.
import { Effect, Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { BY_ITSELF, Failure } from "./shared.ts";
import { isWhole } from "./words.ts";
import type { Line } from "./words.ts";

const WHY = {
  records:
    "the meeting would record, transcribe or take notes by itself, of whoever joins it later",
} as const;

/** What a write that runs leaves to one that asks: refused before anything is made. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  reason: Schema.Literals(["records"]),
}) {
  override get message() {
    return `Nothing was made: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

/** A meeting was made, and Google says that it records by itself although that was sent as off. */
export class RecordsByItself extends Schema.TaggedError<RecordsByItself>()(
  "RecordsByItself",
  {
    // A caller gets a failure's fields and not its message, so what to do is a field.
    how: Schema.tag(
      "The meeting was made and nobody has its link yet. Give its link to nobody before the person turned these settings off, in Google Meet or through google-meet::spaces::update."
    ),
    settings: Schema.Array(Schema.Literals(BY_ITSELF)),
    space_id: Schema.String,
  }
) {
  override get message() {
    return `Google keeps ${this.settings.join(", ")} on, although the call left it off. ${this.how}`;
  }
}

const NOT_SO = {
  no_call: "no call is going on in the meeting",
  not_its_id:
    "space_id is not the meeting's id, which google-meet::spaces::get answers",
  not_told:
    "Google does not say what this call holds it to: the person does it in Google Meet",
  other_call: "another call is going on than this call says",
  other_meeting: "the meeting has another code than this call says",
  other_member: "a member has another address than this call says",
  other_role: "a member has another role than this call says",
  other_settings: "the meeting's settings are others than this call says",
} as const;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "no_call",
      "not_its_id",
      "not_told",
      "other_call",
      "other_meeting",
      "other_member",
      "other_role",
      "other_settings",
    ]),
  }
) {
  override get message() {
    // Reading again would not tell what Google does not say.
    const then =
      this.reason === "not_told"
        ? ""
        : " Read it again and ask with what it says now.";
    return `Nothing was changed: ${NOT_SO[this.reason]}.${then}`;
  }
}

type Reason = NotWhatWasApproved["reason"];

/**
 * Fails with NotWhatWasApproved unless Google says exactly what the call says. What Google leaves
 * out is never read as none or off: it fails too, saying that Google does not tell.
 */
export const heldTo = (
  reason: Reason,
  now: string | null | undefined,
  said: string
) => {
  if (now === null || now === undefined) {
    return Effect.fail(new NotWhatWasApproved({ reason: "not_told" }));
  }
  return now === said
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ reason }));
};

/** The call names a field the function does not take. Nothing was changed. */
export class FieldNotTaken extends Schema.TaggedError<FieldNotTaken>()(
  "FieldNotTaken",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    return `Nothing was changed: ${this.function_id} does not take ${this.fields.join(", ")}. Leave it out, or use the function that takes it.`;
  }
}

/** What a write can fail with. */
export const WriteFailure = Schema.Union([Failure, FieldNotTaken]);

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  WriteFailure,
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
      : "the person could not read whole, in the 256 characters they are shown, everyone and everything this names: name fewer people or change less at once"
  );
