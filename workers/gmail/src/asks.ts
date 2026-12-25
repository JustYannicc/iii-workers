/* oxlint-disable max-classes-per-file -- how a write refuses, a few lines each. */
// How a write that runs refuses what belongs to one that asks, and how one that asks holds a call
// to what the person read. No failure says a person's words or an address: a failure ends up in
// traces, and the caller has them.
import { Effect, Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { service } from "./service.ts";
import { isWhole, reasonOf } from "./words.ts";
import type { Line } from "./words.ts";

const WHY = {
  bins: "every later mail it is about would go to the bin, where Gmail deletes it after 30 days, or nobody can tell (give disposition to say otherwise)",
  deletes:
    "mail deleted in a mail program would then be gone for good, or nobody can tell (give expungeBehavior to say otherwise)",
  draft_files:
    "a file, or a picture in the text, would go out of the draft for good, and goes says which of the files that gmail::drafts::get gives",
  forwards: "it decides who gets the person's mail",
  spam: "Google gets a copy of mail that is moved to Spam",
} as const;

/** What a write that runs leaves to one that asks: refused before anything is changed. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  goes: Schema.optionalKey(
    Schema.Array(Schema.Int).annotate({
      description:
        "Of a draft: the places, from 1, of what would go in files of gmail::drafts::get.",
    })
  ),
  reason: Schema.Literals([
    "bins",
    "deletes",
    "draft_files",
    "forwards",
    "spam",
  ]),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

/** Fails with AsksFirst when `asks`. */
export const leftTo = (
  { id }: { readonly id: string },
  reason: AsksFirst["reason"],
  asks: boolean
) =>
  asks ? Effect.fail(new AsksFirst({ function_id: id, reason })) : Effect.void;

const NOT_SO = {
  other_certificate: "the certificate is not as this call says",
  other_draft:
    "the draft is not as this call says, was changed since, or cannot be read whole",
  other_filter: "the filter is not as this call says",
  other_key_pair: "the key pair is for other addresses than this call says",
  other_keys:
    "the key pairs are kept elsewhere than this call says, or the address uses others now",
  other_label: "the label has another name than this call says",
  other_setting: "the setting is otherwise now than this call says",
  other_senders:
    "the mail is from other senders than this call says, or Gmail does not say from whom",
  other_unsubscribe:
    "the mail names no address to unsubscribe at, or names it otherwise than this call says",
} as const;

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "other_certificate",
      "other_draft",
      "other_filter",
      "other_key_pair",
      "other_keys",
      "other_label",
      "other_senders",
      "other_setting",
      "other_unsubscribe",
    ]),
  }
) {
  override get message() {
    return `Nothing was changed: ${NOT_SO[this.reason]}. Read it again and ask with what it says now.`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (reason: NotWhatWasApproved["reason"], holds: boolean) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason }));

/**
 * Google's own tools do not show everything a draft holds, so it cannot be held against what the
 * person approved. Nothing was sent.
 */
export class NotShownWhole extends Schema.TaggedError<NotShownWhole>()(
  "NotShownWhole",
  { id: Schema.String.annotate({ description: "The draft's id." }) }
) {
  override get message() {
    return `Draft ${this.id} was neither sent nor scheduled: on the way agents take to Gmail, Google does not show everything a draft holds, such as its files and its reply address. So it cannot be held against what was approved. The person can send it in Gmail.`;
  }
}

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
 * A setting goes to Gmail whole, and Gmail does not say what one of its fields is now that the call
 * leaves out. Google does not say either what leaving it out does. Nothing was changed.
 */
export class FieldNotKnown extends Schema.TaggedError<FieldNotKnown>()(
  "FieldNotKnown",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    return `Nothing was changed: Gmail does not say what ${this.fields.join(", ")} is set to now, so leaving it out could change it. Give it to ${this.function_id} too.`;
  }
}

/** Fails with FieldNotKnown when a field of the setting to be sent is still open. */
export const allKnown = (
  { id }: { readonly id: string },
  setting: Readonly<Record<string, string | number | boolean | undefined>>
) => {
  const fields = Object.entries(setting).flatMap(([name, value]) =>
    value === undefined ? [name] : []
  );
  return fields.length === 0
    ? Effect.void
    : Effect.fail(new FieldNotKnown({ fields, function_id: id }));
};

/** What a write can fail with. */
export const WriteFailure = Schema.Union([service.Failure, FieldNotTaken]);

/** The same for one that leaves some of it to one that asks. */
export const RunFailure = Schema.Union([WriteFailure, AsksFirst]);

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  WriteFailure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** What every function that waits for the person says of it. */
export const ASKS = "It runs only after the person approves exactly this call.";

/** What a change that runs says of what it replaces. */
/** What a change says of its `before` when nobody knows whether it was made. */
export const LOOK_FIRST =
  "When Gmail's answer is lost or an error of its own (ServiceUnavailable, UnexpectedAnswer, ServiceRefused with a 5xx status), the change may have been made and before is lost: look before trying again, and read it first when it matters.";
export const HANDS_BACK = `What it replaces comes back as before once Gmail confirms the change: give that back to undo it. ${LOOK_FIRST}`;

/** Why a change that names none of its fields is refused, for `Line.refused`. */
export const nothingOf = (
  given: Readonly<Record<string, string | boolean | null | undefined>>
) =>
  Object.values(given).every((value) => value === undefined)
    ? `it changes nothing; give at least one of ${Object.keys(given).join(", ")}`
    : undefined;

/** At least one of the fields a change names. */
export const changesSomething = <A extends object>(
  ...names: readonly (keyof A & string)[]
) =>
  Schema.makeFilter((input: A) =>
    names.some((name) => input[name] !== undefined)
      ? true
      : `give at least one of ${names.join(", ")}`
  );

/**
 * Refuses a call whose line would not show whole whom or what it must, or says that it is refused:
 * the line and the contract then say the same.
 */
export const showsWhole = <I>(line: (input: I) => Line) =>
  Schema.makeFilter((input: I) => {
    const said = line(input);
    return isWhole(said)
      ? true
      : (reasonOf(said) ??
          "the person could not read whole, in the 256 characters they are shown, everyone and everything this names: name fewer at once");
  });
