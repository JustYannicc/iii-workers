// Changing attendance, the employer's record of a person's working time: each runs only on the
// person's approval of exactly that call, and says in one line what it does.
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import {
  Clock,
  Day,
  Id,
  LocalTime,
  account,
  employee,
  optional,
  text,
} from "../shapes.ts";
import { fitted, listing, whole } from "../words.ts";
import { AskFailure, asking, changesNothing } from "./asking.ts";
import { WebFailure } from "./pages.ts";
import { forWhom, said, saying, whose } from "./said.ts";

const Changed = Schema.Struct({ ok: Schema.Literal(true) });
const WebAskFailure = Schema.Union([WebFailure, NeedsPersonApproval]);

const punching = (way: "in" | "out") =>
  asking({
    description: `Checks the person ${way} now, as the Check-${way} button in Zoho People does. Where Zoho does not let the person's role check ${way} through its API, it presses that button on the web app instead, through iii's browser worker, once the person has signed in there with zoho-people::pages::sign-in; a note cannot be sent that way, and note_left_out then says so.`,
    error: WebAskFailure,
    id: `zoho-people::attendance::check-${way}`,
    input: Schema.Struct({
      account,
      note: text(`A note on the check-${way}.`),
    }),
    line: ({ account: as, note }) =>
      fitted(
        (most) =>
          `Check you ${way} now in Zoho People, on your employer's attendance record${note === undefined ? "" : `${saying("with the note", note, most)} (left out if only its web page lets you)`}`,
        as
      ),
    output: Schema.Struct({
      note_left_out: optional(
        Schema.Boolean,
        "The web app's button was pressed, which takes no note: the one given was not sent."
      ),
      ok: Schema.Literal(true),
    }),
  });

export const { contract: checkIn, describe: describeCheckIn } = punching("in");
export const { contract: checkOut, describe: describeCheckOut } =
  punching("out");

export const { contract: addAttendance, describe: describeAddAttendance } =
  asking({
    description:
      "Adds a check-in, and its check-out when given, for any day, past days included. Zoho lets only attendance admins add entries this way; anyone else corrects a past day with zoho-people::attendance::regularize.",
    error: AskFailure,
    id: "zoho-people::attendance-entries::create",
    input: Schema.Struct({
      account,
      check_in: LocalTime,
      check_out: optional(LocalTime, "The check-out that goes with it."),
      employee,
      time_zone: optional(
        Schema.NonEmptyString,
        "The time zone the times are in, such as Europe/Paris. The employee's own in Zoho unless given."
      ),
    }),
    line: ({ account: as, check_in, check_out, employee: who, time_zone }) =>
      fitted(
        () =>
          `Add attendance for ${forWhom(who)} in Zoho People: in ${check_in}, ${check_out === undefined ? "no check-out" : `out ${check_out}`}${time_zone === undefined ? "" : `, time zone ${whole(time_zone)}`}. Payroll may read it`,
        as
      ),
    output: Schema.Struct({
      added: Schema.Int,
      skipped: Schema.Array(Schema.String).annotate({
        description: "What Zoho said about each entry it did not add.",
      }),
    }),
    wrong: ({ check_in, check_out }) =>
      check_out === undefined || check_out > check_in
        ? undefined
        : "check_out must come after check_in",
  });

const ChangedFrom = Schema.Struct({
  ...Changed.fields,
  before: Schema.Struct({
    check_in: optional(LocalTime, "The check-in before."),
    check_out: optional(LocalTime, "The check-out before."),
  }),
});
const EntryRef = {
  date: Day.annotate({ description: "The day the entry counts for." }),
  id: Id.annotate({
    description: "The entry's id, from zoho-people::attendance-entries::list.",
  }),
};

const NOW =
  "as zoho-people::attendance-entries::list gives it; leave out when it has none. The person reads it when approving, and nothing changes when it is otherwise.";

export const {
  contract: updateAttendance,
  describe: describeUpdateAttendance,
} = asking({
  description:
    "Changes one attendance entry's check-in or check-out time, or its notes. The times it replaced come back in before; Zoho does not say what a note read before.",
  error: AskFailure,
  id: "zoho-people::attendance-entries::update",
  input: Schema.Struct({
    account,
    ...EntryRef,
    check_in: optional(LocalTime, "The new check-in."),
    check_in_note: text("The new note on the check-in."),
    check_in_now: optional(LocalTime, `The check-in now, ${NOW}`),
    check_out: optional(LocalTime, "The new check-out."),
    check_out_note: text("The new note on the check-out."),
    check_out_now: optional(LocalTime, `The check-out now, ${NOW}`),
    employee,
  }),
  line: (input) =>
    fitted(
      (most) =>
        `Change ${whose(input.employee)} attendance of ${input.date} in Zoho People (${input.id}; now in ${input.check_in_now ?? "none"}, out ${input.check_out_now ?? "none"}): ${listing(
          input.check_in !== undefined && `in ${input.check_in}`,
          input.check_out !== undefined && `out ${input.check_out}`,
          said("in note", input.check_in_note, most),
          said("out note", input.check_out_note, most)
        )}${input.check_in_note === undefined && input.check_out_note === undefined ? "" : ". Any old note is lost"}`,
      input.account
    ),
  output: ChangedFrom,
  wrong: (input) =>
    changesNothing(Object.keys(input), [
      "account",
      "check_in_now",
      "check_out_now",
      "date",
      "employee",
      "id",
    ]),
});

export const {
  contract: deleteAttendance,
  describe: describeDeleteAttendance,
} = asking({
  description:
    "Deletes one attendance entry, for good. What its check-in and check-out were comes back in before.",
  error: AskFailure,
  id: "zoho-people::attendance-entries::delete",
  input: Schema.Struct({
    account,
    ...EntryRef,
    check_in_now: optional(LocalTime, `The check-in now, ${NOW}`),
    check_out_now: optional(LocalTime, `The check-out now, ${NOW}`),
    employee,
  }),
  line: (input) =>
    fitted(
      () =>
        `Delete FOR GOOD ${whose(input.employee)} attendance entry of ${input.date} in Zoho People (${input.id}): in ${input.check_in_now ?? "none"}, out ${input.check_out_now ?? "none"}, and its notes. Payroll may read it`,
      input.account
    ),
  output: ChangedFrom,
});

export const { contract: regularize, describe: describeRegularize } = asking({
  description:
    "Asks for a past day's attendance to be corrected to the times given, as Regularization in Zoho People does: the request goes to the person's approver, and the day changes once it is approved, or at once where the organisation has no approver for it.",
  error: AskFailure,
  id: "zoho-people::attendance::regularize",
  input: Schema.Struct({
    account,
    check_in: Clock.annotate({
      description: "When the person actually checked in, as HH:MM.",
    }),
    check_out: Clock.annotate({
      description: "When the person actually checked out, as HH:MM.",
    }),
    date: Day,
    description: text("What happened, for the approver."),
    reason: text(
      "The reason, as the organisation names its reasons, such as Forgot to Check-Out."
    ),
  }),
  line: ({ account: as, check_in, check_out, date, description, reason }) =>
    fitted(
      (most) =>
        `Ask your approver in Zoho People to correct your attendance of ${date} to ${check_in}-${check_out}${saying("reason", reason, most)}${saying("saying", description, most)}`,
      as
    ),
  output: Changed,
  wrong: ({ check_in, check_out }) =>
    check_out > check_in ? undefined : "check_out must come after check_in",
});
