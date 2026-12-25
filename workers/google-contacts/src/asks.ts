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
    "the contact has a photo, or Google does not say, and this worker cannot bring a replaced one back",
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
  other_group:
    "the group is called otherwise, or holds other contacts or another number of them, than this call says",
  other_contacts:
    "contacts are called or known otherwise than this call says, or Google does not give them under these resource names any more",
  other_name:
    "a contact is called otherwise than this call says, or Google gives another one for its resource_name",
} as const;

/** The most contacts a message names. */
const MOST_NAMED = 5;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals(["other_contacts", "other_group", "other_name"]),
    resource_names: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "With other_contacts, each contact it is so of.",
      })
    ),
  }
) {
  override get message() {
    const { resource_names: those = [] } = this;
    if (those.length === 0) {
      return `Nothing was changed: ${NOT_SO[this.reason]}. Read it again and ask with what it says now.`;
    }
    const more = those.length - MOST_NAMED;
    return `Nothing was changed: ${NOT_SO[this.reason]} (${those.slice(0, MOST_NAMED).join(", ")}${more > 0 ? ` and ${more} more, all in resource_names` : ""}). Read them again and ask with what they say now.`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (reason: NotWhatWasApproved["reason"], holds: boolean) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason }));

/** The group is none the person made. Nothing was changed. */
export class NotTheirLabel extends Schema.TaggedError<NotTheirLabel>()(
  "NotTheirLabel",
  { group: Schema.String }
) {
  override get message() {
    return `Nothing was changed: ${this.group} is a group of Google's own, or Google does not say what it is. Only a label the person made is deleted.`;
  }
}

/** A merge that wrote the first contact and could not delete the others, or does not know. */
export class MergedNotDeleted extends Schema.TaggedError<MergedNotDeleted>()(
  "MergedNotDeleted",
  {
    merged: Schema.String.annotate({
      description: "The first contact, which holds what the others had.",
    }),
    not_deleted: Schema.Array(Schema.String).annotate({
      description: "The others, which may all still be there.",
    }),
    reason: Schema.String,
  }
) {
  override get message() {
    return `${this.merged} is changed already and holds what the others had, but they were not deleted, or nobody knows (${this.reason}). See which of them are still there, then merge those again, which repeats nothing, or delete them.`;
  }
}

/** The call names a field the function does not take. Nothing was changed. */
export class FieldNotTaken extends Schema.TaggedError<FieldNotTaken>()(
  "FieldNotTaken",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    const what = this.fields.includes("from_profile")
      ? "An entry with from_profile is not the contact's own: leave that whole entry out, not the word alone."
      : "Leave it out, or use the function that takes it.";
    return `Nothing was changed: ${this.function_id} does not take ${this.fields.join(", ")}. ${what}`;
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

/** Parts that say others in one text, which are old once one of those changes. */
const TEXTS = new Set(["formatted", "phonetic_full", "text", "unstructured"]);

/**
 * A change leaves open what becomes of parts that entries held have: other entries come in their
 * place, or a part that says the same changes. Nothing was changed. It names parts, never what they
 * say.
 */
export class PartsNotNamed extends Schema.TaggedError<PartsNotNamed>()(
  "PartsNotNamed",
  {
    entries: Schema.Array(
      Schema.Struct({
        entry: Schema.NullOr(Schema.Int).annotate({
          description:
            "Which of the field's entries it is, from 1, in the order google-contacts::people::get shows them, where a linked profile's entries come after the contact's own; null for the name and the birthday.",
        }),
        field: Schema.String.annotate({
          description: "The field, as this function takes it.",
        }),
        known_by: Schema.NullOr(Schema.String).annotate({
          description:
            "The part that tells the entry from others, such as name for a job; look it up with google-contacts::people::get.",
        }),
        parts: Schema.Array(Schema.String).annotate({
          description:
            "The parts to give in every entry that takes its place: as they are, changed, or null to take them away. main is true or false, never null. A text that says other parts in one (formatted, unstructured, phonetic_full, a birthday's text) is given changed or as null: as it was, it would say what is changed.",
        }),
      })
    ),
    resource_name: Schema.String,
  }
) {
  override get message() {
    const said = this.entries.map(({ entry, field, known_by, parts }) => {
      const which = entry === null ? field : `${field}, entry ${entry}`;
      return `${which}${known_by === null ? "" : `, known by its ${known_by}`}: ${parts.join(", ")}`;
    });
    const parts = new Set(this.entries.flatMap((each) => each.parts));
    const texts = [...parts].filter((part) => TEXTS.has(part));
    const more = [
      ...(parts.has("main") ? [" Give main as true or false, not null."] : []),
      ...(texts.length === 0
        ? []
        : [
            ` Give ${texts.join(", ")} changed or as null, not as it was: it says in one text what the call changes.`,
          ]),
    ];
    return `Nothing was changed: the call does not say what becomes of parts ${this.resource_name} has now (${said.join("; ")}). Read the contact, then give each part as it is, changed, or as null to take it away.${more.join("")}`;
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
