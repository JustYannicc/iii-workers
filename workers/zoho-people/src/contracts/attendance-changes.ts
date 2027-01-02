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
import { fitted, fittedIn, fittedOrBrief, listing, whole } from "../words.ts";
import { AskFailure, asking, changesNothing } from "./asking.ts";
import { WebFailure } from "./pages.ts";
import { forWhom, goesTo, said, saying, whose } from "./said.ts";

const Changed = Schema.Struct({ ok: Schema.Literal(true) });
const WebAskFailure = Schema.Union([WebFailure, NeedsPersonApproval]);

/**
 * Managers or others may be notified of a changed entry, and of a late or early check-in or
 * check-out, where the organisation set that.
 * https://help.zoho.com/portal/en/kb/people/administrator-guide/attendance-management/settings/articles/check-in-and-check-out-preferences
 */
const TOLD = "managers may be told";

const punching = (way: "in" | "out") =>
  asking({
    title: `Check ${way}`,
    description: `Checks the person ${way} now, as the Check-${way} button in Zoho People does. Where Zoho does not let the person's role check ${way} through its API, it presses that button on the web app instead, through iii's browser worker, once the person has signed in there with zoho-people::pages::sign-in; a note cannot be sent that way, and note_left_out then says so, and Zoho may record a location with it.`,
    error: WebAskFailure,
    id: `zoho-people::attendance::check-${way}`,
    input: Schema.Struct({
      account,
      note: text(`A note on the check-${way}.`),
    }),
    // Zoho takes a location from the browser, or from the network address when that gives none:
    // https://help.zoho.com/portal/en/kb/people/administrator-guide/attendance-management/settings/articles/check-in-and-check-out-preferences
    line: ({ account: as, note }) =>
      fitted(
        (most) =>
          `Check you ${way} now in Zoho People, on your employer's attendance record${saying("with the note", note, most)}. If only its web page lets you, ${note === undefined ? "" : "the note is left out and "}a location may be recorded. If it is late or early, ${TOLD}`,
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
    title: "Add a check-in and check-out",
    description:
      "Adds a check-in, and its check-out when given, for any day, past days included. Zoho lets only attendance admins add entries this way; anyone else corrects a past day with zoho-people::attendance::regularize.",
    error: AskFailure,
    id: "zoho-people::attendance-entries::create",
    input: Schema.Struct({
      account,
      check_in: LocalTime.annotate({
        description: "The check-in, as YYYY-MM-DDTHH:MM, in time_zone.",
      }),
      check_out: optional(
        LocalTime,
        "The check-out that goes with it, in time_zone too."
      ),
      employee,
      time_zone: optional(
        Schema.NonEmptyString,
        "The time zone the times are in, such as Europe/Paris. Needed for another employee, since Zoho does not say whose it takes without one; for the person's own entry, theirs in Zoho unless given."
      ),
    }),
    // Without a time zone Zoho takes "the user's", which may be the employee's or the account's:
    // https://www.zoho.com/people/api/v3/attendance/entries-bulk-add.html
    line: ({ account: as, check_in, check_out, employee: who, time_zone }) =>
      fitted(
        (most) =>
          `Add attendance for ${forWhom(who, most)} in Zoho People: in ${check_in}, ${check_out === undefined ? "no check-out" : `out ${check_out}`}${time_zone === undefined ? ", in your time zone in Zoho" : `, time zone ${whole(time_zone)}`}. Payroll may read it; ${TOLD}`,
        as
      ),
    output: Schema.Struct({
      added: Schema.Int,
      skipped: Schema.Array(Schema.String).annotate({
        description: "What Zoho said about each entry it did not add.",
      }),
    }),
    wrong: ({ check_in, check_out, employee: who, time_zone }) => {
      if (who !== undefined && time_zone === undefined) {
        return "another employee's entry needs time_zone: Zoho does not say whose it takes without one, and payroll may read the hours";
      }
      return check_out === undefined || check_out > check_in
        ? undefined
        : "check_out must come after check_in";
    },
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

interface Entry {
  readonly check_in?: string | undefined;
  readonly check_in_note?: string | undefined;
  readonly check_in_now?: string | undefined;
  readonly check_out?: string | undefined;
  readonly check_out_note?: string | undefined;
  readonly check_out_now?: string | undefined;
}

/** Which of an entry's times a change leaves as it is. */
const staying = (input: Entry, isBrief: boolean) => {
  const isInKept =
    input.check_in === undefined && input.check_in_now !== undefined;
  const isOutKept =
    input.check_out === undefined && input.check_out_now !== undefined;
  if (isInKept && isOutKept) {
    return isBrief ? "; times stay" : "; in and out stay";
  }
  if (isInKept) {
    return "; in stays";
  }
  return isOutKept ? "; out stays" : "";
};

/**
 * What becomes of the notes that are there: a new one takes the place of its own, and Zoho does not say
 * whether it keeps one the call leaves out.
 */
const notesGone = (
  { check_in_note: onIn, check_out_note: onOut }: Entry,
  isBrief: boolean
) => {
  if (onIn === undefined && onOut === undefined) {
    return isBrief ? "Old notes may go" : "Any old note may be lost";
  }
  if (onIn !== undefined && onOut !== undefined) {
    return isBrief ? "Old notes go" : "Any old notes are lost";
  }
  const [gone, other] = onOut === undefined ? ["in", "out"] : ["out", "in"];
  return isBrief
    ? `Old ${gone} note goes, ${other} note may`
    : `Any old ${gone} note is lost, an ${other} note may be`;
};

export const {
  contract: updateAttendance,
  describe: describeUpdateAttendance,
} = asking({
  title: "Change a check-in or check-out",
  description:
    "Changes one attendance entry's check-in or check-out time, or its notes. A time the call leaves out is sent to Zoho again as it was, to the minute. A note cannot stay that way: Zoho gives none back, and does not say whether it keeps one the call leaves out, so ask the person for it and give it again. The times it replaced come back in before.",
  error: AskFailure,
  helps:
    "say both notes in fewer words, in the one call, since a note left out may be lost",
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
  line: (input) => {
    const says = (form: "brief" | "full" | "short") => (most: number) => {
      const isBrief = form !== "full";
      // A short line says the day once, and leaves out nobody who may read or hear of it.
      const at = (time: string | undefined) =>
        isBrief && time?.startsWith(`${input.date}T`) === true
          ? time.slice(input.date.length + 1)
          : (time ?? "none");
      const now = { in: at(input.check_in_now), out: at(input.check_out_now) };
      const what = `${listing(
        input.check_in !== undefined && `in ${at(input.check_in)}`,
        input.check_out !== undefined && `out ${at(input.check_out)}`,
        said("in note", input.check_in_note, most, form === "short"),
        said("out note", input.check_out_note, most, form === "short")
      )}${staying(input, isBrief)}. ${notesGone(input, isBrief)}`;
      // The shortest leaves out the entry's number, which says nothing to a person: the entry is held to
      // the day, the times and the owner they read.
      return isBrief
        ? `Change ${whose(input.employee, most)} Zoho attendance of ${input.date}${form === "short" ? "" : ` (${input.id})`}, now ${now.in} to ${now.out}: ${what}. Payroll and managers may see it`
        : `Change ${whose(input.employee, most)} attendance of ${input.date} in Zoho People (${input.id}; now in ${now.in}, out ${now.out}): ${what}. Payroll may read it; ${TOLD}`;
    };
    return fittedIn(
      [says("full"), says("brief"), says("short")],
      input.account
    );
  },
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
  title: "Delete a check-in and check-out",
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
      (most) =>
        `Delete FOR GOOD ${whose(input.employee, most)} attendance entry of ${input.date} in Zoho People (${input.id}): in ${input.check_in_now ?? "none"}, out ${input.check_out_now ?? "none"}, and its notes. Payroll may read it; ${TOLD}`,
      input.account
    ),
  output: ChangedFrom,
});

export const { contract: regularize, describe: describeRegularize } = asking({
  title: "Ask to correct attendance",
  description:
    "Asks for a past day's attendance to be corrected to the times given, as Regularization in Zoho People does: the request goes to the person's approver, and the day changes once it is approved; where the organisation has no approver for it, it may change at once. As the organisation set, the times are added beside the day's entries or replace its first check-in and last check-out.",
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
  // https://help.zoho.com/portal/en/kb/people/administrator-guide/attendance-management/settings/articles/attendance-regularization-zp
  line: ({ account: as, check_in, check_out, date, description, reason }) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Ask in Zoho People to correct your attendance of ${date} to ${check_in}-${check_out}${saying("reason", reason, most)}${saying("saying", description, most)}. ${goesTo(isBrief)}. ${isBrief ? "It adds to or replaces that day's entries" : "It adds an entry or replaces the first in and last out, as your organisation set"}`,
      as
    ),
  output: Changed,
  wrong: ({ check_in, check_out }) =>
    check_out > check_in ? undefined : "check_out must come after check_in",
});
