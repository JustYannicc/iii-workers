/* oxlint-disable max-classes-per-file -- how a write refuses, a few lines each. */
// How a write that runs refuses what belongs to one that asks, and how one that asks holds a call
// to what the person read. No failure says a person's name, address or number: a failure ends up
// in traces, and the caller has them.
import { Effect, Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { service } from "./service.ts";
import { isWhole } from "./words.ts";
import type { Line } from "./words.ts";

const WHY = {
  has_photo:
    "the contact has a photo, or Google does not say, and nothing brings a replaced one back",
} as const;

/** What a write that runs leaves to one that asks: refused before anything is changed. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  reason: Schema.Literals(["has_photo"]),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

const NOT_SO = {
  other_name: "the contact is called otherwise than this call says",
} as const;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  { reason: Schema.Literals(["other_name"]) }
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

/**
 * A contact would leave a group Google lets nobody into any more, so nothing could put it back.
 * Nothing was changed.
 */
export class NoWayBack extends Schema.TaggedError<NoWayBack>()("NoWayBack", {
  group: Schema.String.annotate({
    description: "The group's resource_name, such as contactGroups/friends.",
  }),
}) {
  override get message() {
    return `Nothing was changed: ${this.group} is an old group of Google's own, or Google does not say what it is, and a contact taken out of such a group cannot be put back. Leave the contact in it; in labels, name it too.`;
  }
}

/** A field to be replaced holds something no write could put back. Nothing was changed. */
export class PartNotKept extends Schema.TaggedError<PartNotKept>()(
  "PartNotKept",
  {
    parts: Schema.Array(Schema.String).annotate({
      description:
        "Each field to be replaced, and the part of it, as Google calls it, that this worker cannot write.",
    }),
    resource_name: Schema.String,
  }
) {
  override get message() {
    return `Nothing was changed: ${this.resource_name} holds something that could not be put back once it is replaced (${this.parts.join(", ")}). Leave that field out; the person can change it in Google Contacts.`;
  }
}

/**
 * An entry would go and another come in its place without a word on a part that few contacts have,
 * and nobody can tell whether it is the same entry. Nothing was changed.
 */
export class PartsNotNamed extends Schema.TaggedError<PartsNotNamed>()(
  "PartsNotNamed",
  {
    parts: Schema.Array(Schema.String).annotate({
      description:
        "Each field, and the part of it to give: as it is, changed, or null to take it away.",
    }),
    resource_name: Schema.String,
  }
) {
  override get message() {
    return `Nothing was changed: the call does not say what becomes of parts that ${this.resource_name} has now (${this.parts.join(", ")}). Read the contact, then give each as it is, changed, or as null to take it away.`;
  }
}

/** What a write can fail with. */
export const WriteFailure = Schema.Union([service.Failure, FieldNotTaken]);

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  WriteFailure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** What every function that waits for the person says of it. */
export const ASKS = "It runs only after the person approves exactly this call.";

/** What a change that runs says of what it replaces. */
export const HANDS_BACK =
  "What it replaces comes back as before: give that back to undo it. An answer that is lost loses it too, so read it first when it matters.";

/** Refuses a call whose line would not show whole whom or what it must. */
export const showsWhole = <I>(line: (input: I) => Line) =>
  Schema.makeFilter((input: I) =>
    isWhole(line(input))
      ? true
      : "the person could not read whole, in the 256 characters they are shown, everything this names"
  );
