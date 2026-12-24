/* oxlint-disable max-classes-per-file -- how a write refuses, a few lines each. */
// What every write of this worker shares: it asks the person, or refuses whatever they say. Hardly
// anything here is the administrator's own, so nothing runs without asking. No failure says a name
// or an address: a failure ends up in traces, and the caller has them.
import { Effect, Schema } from "effect";
import { describeId, NeedsPersonApproval } from "person-approval/contract";

import { without } from "./lists.ts";
import type { Replacing } from "./lists.ts";
import { Failure, writes } from "./shared.ts";
import { isWhole } from "./words.ts";
import type { Line } from "./words.ts";

const What = Schema.Literals([
  "app",
  "app password",
  "building",
  "device",
  "field with several values",
  "group",
  "list of address lines",
  "list of features",
  "list of floors",
  "list of values",
  "member",
  "org unit",
  "organization",
  "print server",
  "printer",
  "room",
  "user",
]);

/** An approved call names something other than what the person read. Nothing was changed. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  { what: What }
) {
  override get message() {
    if (this.what === "field with several values") {
      return "Nothing was changed: a custom field that this call gives one value has several at Google. Give it the whole list, and in values_gone what goes, as google-admin::users::get with with_custom_fields reads them.";
    }
    const how =
      this.what === "list of values"
        ? "Read them again with google-admin::users::get and with_custom_fields, and ask with every value exactly as it is there."
        : "Read it again and ask with what it says now.";
    return `Nothing was changed: the ${this.what} is otherwise at Google than this call says, or is not there. ${how}`;
  }
}

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (what: typeof What.Type, holds: boolean) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ what }));

/** Fields one would look for in a function, and the function that has them. */
const ELSEWHERE = new Map([
  ["google-admin::users::create archived", "google-admin::users::set-archived"],
  ["google-admin::users::update archived", "google-admin::users::set-archived"],
]);

/** Where the first of these fields is taken, when another function does. */
export const takenBy = (function_id: string, fields: readonly string[]) =>
  fields
    .map((field) => ELSEWHERE.get(`${function_id} ${field}`))
    .find((each) => each !== undefined);

/** The call names a field the function does not take. Nothing was changed. */
export class FieldNotTaken extends Schema.TaggedError<FieldNotTaken>()(
  "FieldNotTaken",
  { fields: Schema.Array(Schema.String), function_id: Schema.String }
) {
  override get message() {
    const other = takenBy(this.function_id, this.fields);
    return `Nothing was changed: ${this.function_id} does not take ${this.fields.join(", ")}. ${other === undefined ? "Leave it out, or use the function that takes it" : `${other} does that`}.`;
  }
}

/** The group carries an admin role, or may: who joins or leaves it gains or loses that power. */
export class GroupHoldsRole extends Schema.TaggedError<GroupHoldsRole>()(
  "GroupHoldsRole",
  { reason: Schema.Literals(["holds_role", "cannot_tell"]) }
) {
  override get message() {
    const why =
      this.reason === "holds_role"
        ? "the group, or one it is in, holds an admin role, which its members have through it"
        : "nobody can tell whether the group, or one it is in, holds an admin role, which its members would have through it";
    return `Nothing was changed: ${why}. A person does this in the Admin console.`;
  }
}

/** The call would lock out the account it is made with. */
export class OwnAccount extends Schema.TaggedError<OwnAccount>()("OwnAccount", {
  is_known: Schema.Boolean,
}) {
  override get message() {
    return `Nothing was changed: ${this.is_known ? "this is" : "nobody can tell that this is not"} the account the call is made with, which would lock itself out. Another administrator does this.`;
  }
}

/** What no single approval bounds is not done here at all. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, instead: Schema.String }
) {
  override get message() {
    return `Nothing was changed: ${this.capability} is not done here, whatever a person approves, since one line cannot say what it brings. An administrator does it in Google's Admin console: ${this.instead}.`;
  }
}

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  FieldNotTaken,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

const ASKS = "It runs only after the person approves exactly this call.";

/** The parts of a function that waits for the person, whose line says all of it. */
export const asks = (id: string, description: string) => ({
  ...writes,
  approvalDescribe: describeId({ id }),
  description: `${description} ${ASKS}`,
  error: SendFailure,
  id,
  onBehalf: "sends" as const,
});

/** The same for one that may cost the organization money. */
export const spends = (id: string, description: string) => ({
  ...asks(id, description),
  onBehalf: "spends" as const,
});

/** What each function that is never done here would do, and where a person does it, by its id. */
const NEVER = new Map<string, { capability: string; instead: string }>();

/**
 * The parts of a write that no approval of one call bounds: it opens somebody else's account or
 * data, gives or takes admin power, or changes something for people nobody can list.
 */
export const administers = (
  id: string,
  {
    capability,
    does,
    instead,
  }: { capability: string; does: string; instead: string }
) => {
  NEVER.set(id, { capability, instead });
  return {
    ...writes,
    approvalDescribe: describeId({ id }),
    description: `${does} It refuses every call with NotPossible, whatever a person approves: an administrator does it in Google's Admin console (${instead}).`,
    error: Schema.Union([Failure, NotPossible, NeedsPersonApproval]),
    id,
    onBehalf: "administers" as const,
    refuses: `No approval of one call bounds ${capability}.`,
  };
};

/** Why such a function refuses. */
export const never = ({ id }: { readonly id: string }) =>
  new NotPossible(
    NEVER.get(id) ?? { capability: id, instead: "admin.google.com" }
  );

/** What a change that asks says of what it replaces. */
export const HANDS_BACK =
  "What it replaces comes back as before; null for what Google did not have.";

/** What an update replaced, by field, as Google had it. */
export const Before = Schema.Record(Schema.String, Schema.Json);

/** Refuses a call whose line would not show whole whom and what it must. */
export const showsWhole = <I>(
  line: (input: I) => Line,
  instead: (input: I) => string = () => ""
) =>
  Schema.makeFilter((input: I) =>
    isWhole(line(input))
      ? true
      : `the person could not read whole, in the 256 characters they are shown, everything this names: change fewer things in one call, or say it shorter${instead(input)}; where names alone are too long, an administrator does it in Google's Admin console`
  );

/** What a call says of a list it gives: Google takes it as the whole list. */
export const goneFrom = (list: string, now: string) =>
  `Exactly what goes when ${list} takes the place of the list there is: each of ${now} that ${list} leaves out, and empty when nothing goes. It goes with ${list}, and only with it. The person reads it when approving, and nothing changes when anything else would go.`;

/** What a call can say of a long list instead of showing the person all of it. */
export const newIn = (list: string) =>
  `Only with a ${list} too long for the person to read whole: exactly its entries that are not there yet, and empty when none is. They then read these, each with the one it comes after, what goes, and how many stay as they are. Those that stay keep their order, and nothing changes when anything is otherwise by then.`;

/** What to do where a list is too long to be read whole. */
export const orOnlyNew = (name: string) => () =>
  `; of a long list, name what is new in ${name}, and they read that instead of all of it`;

/** Refuses a list without what goes for it, and the other way round. */
export const saysWhatGoes = <A>(
  pair: (input: A) => { readonly given: unknown; readonly gone: unknown },
  names: string
) =>
  Schema.makeFilter((input: A) => {
    const { given, gone } = pair(input);
    return (given === undefined) === (gone === undefined)
      ? true
      : `${names} go together: Google takes the list as the whole one, so the call says what it leaves out`;
  });

/** Refuses what a call says is new in a list and does not give in it. */
export const givesWhatIsNew = <A>(
  told: (input: A) => Pick<Replacing, "added" | "given">,
  names: string
) =>
  Schema.makeFilter((input: A) => {
    const { added, given } = told(input);
    return added === undefined ||
      (given !== undefined && without(added, given).length === 0)
      ? true
      : `${names}: what is new in a list is in the list itself too`;
  });

/** Refuses a call that would change nothing: an approval of it would mislead. */
export const changesSomething = <A extends object>(
  changes: (input: A) => object
) =>
  Schema.makeFilter((input: A) =>
    Object.values(changes(input)).some((value) => value !== undefined)
      ? true
      : "give at least one thing to change"
  );

const READ =
  "The person reads it when approving, and nothing changes when it is otherwise.";

/** What the person reads of the thing a call names, as it is now. */
export const now = (what: string) =>
  Schema.NullOr(Schema.String).annotate({
    description: `${what} now; null when it has none. ${READ}`,
  });
export const readNow = (description: string) => `${description} ${READ}`;
