// Applying for leave and cancelling it: the approver gets it and colleagues see who is away, so
// each runs only on the person's approval of exactly that call.
import { Schema } from "effect";

import {
  Clock,
  Day,
  Id,
  account,
  employee,
  employee_name,
  nameNow,
  optional,
  text,
} from "../shapes.ts";
import { fittedOrBrief } from "../words.ts";
import { AskFailure, asking, closed } from "./asking.ts";
import {
  called,
  days,
  forWhom,
  goesTo,
  mayWait,
  saying,
  whose,
} from "./said.ts";

const PartDay = closed(
  Schema.Struct({
    count: optional(Schema.Finite, "1 for a whole day, 0.5 for half."),
    date: Day,
    end: optional(Clock, "When it ends, for leave by the hour."),
    half: optional(
      Schema.Literals(["first", "second"]),
      "Which half of the day, for half a day."
    ),
    start: optional(Clock, "When it starts, for leave by the hour."),
  })
);

/** One day that is no whole day, with all the call says of it. */
const partly = (day: typeof PartDay.Type) =>
  [
    day.date,
    day.half === undefined ? undefined : `${day.half} half`,
    day.count === undefined ? undefined : `counted ${day.count}`,
    // Zoho's page gives no default for which part it then is.
    (day.count ?? 1) < 1 && (day.half ?? day.start) === undefined
      ? "(which part not said)"
      : undefined,
    day.start === undefined ? undefined : `from ${day.start}`,
    day.end === undefined ? undefined : `until ${day.end}`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");

/**
 * Where leave goes, and what follows: a type of leave may be unpaid, leave beyond the balance is unpaid
 * or taken off later credits, as the organisation set, and a team sees who of it is on leave. The
 * README says when it goes unpaid: the line has no room.
 * https://help.zoho.com/portal/en/kb/people/administrator-guide/leave/settings/articles/setting-up-leave-policies-in-zoho-people
 * https://help.zoho.com/portal/en/kb/people/administrator-guide/leave/user-service/articles/user-service-leave
 */
const follows = (isBrief: boolean) =>
  isBrief
    ? `${goesTo(isBrief)}, may go unpaid, and colleagues can see the leave`
    : `${goesTo(isBrief)}. All or part may go unpaid; colleagues can see the leave`;

export const { contract: createLeave, describe: describeCreateLeave } = asking({
  title: "Ask for leave",
  description:
    "Applies for leave in Zoho People, for the person or, where the account may, another employee. It goes to the approver as the web app's Apply Leave does, or may count at once where the organisation set none, and colleagues can see the leave. All of it, or what exceeds the balance, may go unpaid, and weekends and holidays in or beside it may count, as the organisation set.",
  error: AskFailure,
  id: "zoho-people::leave::create",
  input: Schema.Struct({
    account,
    days: optional(
      Schema.Array(PartDay),
      "Days that are not whole days. Every day in the range is a whole day unless listed."
    ),
    employee,
    from: Day,
    reason: text("Why, for the approver."),
    to: Day,
    type_id: Id.annotate({
      description: "The leave type, from zoho-people::leave::balance.",
    }),
    type_name: nameNow("leave type"),
    unit: optional(
      Schema.Literals(["days", "hours"]),
      "Whether the leave is counted in days or hours, as its type is; days unless given."
    ),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Apply in Zoho People for leave for ${forWhom(input.employee, most)}: ${called(input.type_name, input.type_id)}, ${days(input)}${(input.days ?? []).map((day) => `, ${partly(day)}`).join("")}${input.unit === "hours" ? ", counted in hours" : ""}${saying("reason", input.reason, most)}. ${follows(isBrief)}`,
      input.account
    ),
  output: Schema.Struct({ id: Id }),
  wrong: ({ days: parts = [], from, to }) => {
    if (to < from) {
      return "to must not come before from";
    }
    const listed = parts.map(({ date }) => date);
    if (listed.some((date) => date < from || date > to)) {
      return "days lists a day outside from and to";
    }
    return new Set(listed).size === listed.length
      ? undefined
      : "days lists a day twice";
  },
});

export const { contract: cancelLeave, describe: describeCancelLeave } = asking({
  title: "Cancel leave",
  description:
    "Cancels a leave request in Zoho People. Approved leave may need the approver to agree to the cancellation. Nothing is cancelled when the request is of another type, over other days or somebody else's than the call says.",
  error: AskFailure,
  id: "zoho-people::leave::cancel",
  input: Schema.Struct({
    account,
    employee_name,
    from: Day.annotate({
      description: "Its first day, as zoho-people::leave::list gives it.",
    }),
    id: Id.annotate({
      description: "The request, from zoho-people::leave::list.",
    }),
    reason: text("Why, for the approver."),
    to: Day.annotate({
      description: "Its last day, as zoho-people::leave::list gives it.",
    }),
    type_name: nameNow("leave type"),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Cancel ${whose(input.employee_name, most)} leave in Zoho People: ${called(input.type_name, input.id)}, ${days(input)}${saying("reason", input.reason, most)}. ${mayWait(isBrief)}`,
      input.account
    ),
  output: Schema.Struct({ id: Id }),
});
