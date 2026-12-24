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
import { fitted } from "../words.ts";
import { AskFailure, asking } from "./asking.ts";
import { called, days, forWhom, saying, whose } from "./said.ts";

const PartDay = Schema.Struct({
  count: optional(Schema.Finite, "1 for a whole day, 0.5 for half."),
  date: Day,
  end: optional(Clock, "When it ends, for leave by the hour."),
  half: optional(
    Schema.Literals(["first", "second"]),
    "Which half of the day, for half a day."
  ),
  start: optional(Clock, "When it starts, for leave by the hour."),
}).annotate({ parseOptions: { onExcessProperty: "error" } });

/** One day that is no whole day, with all the call says of it. */
const partly = (day: typeof PartDay.Type) =>
  [
    day.date,
    day.half === undefined ? undefined : `${day.half} half`,
    day.count === undefined ? undefined : `counted ${day.count}`,
    day.start === undefined ? undefined : `from ${day.start}`,
    day.end === undefined ? undefined : `until ${day.end}`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");

export const { contract: createLeave, describe: describeCreateLeave } = asking({
  description:
    "Applies for leave in Zoho People, for the person or, where the account may, another employee. It goes to the approver as the web app's Apply Leave does, and colleagues may see it.",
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
    fitted(
      (most) =>
        `Apply in Zoho People for leave for ${forWhom(input.employee)}: ${called(input.type_name, input.type_id)}, ${days(input)}${(input.days ?? []).map((day) => `, ${partly(day)}`).join("")}${input.unit === "hours" ? ", counted in hours" : ""}${saying("reason", input.reason, most)}. The approver gets it`,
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
    fitted(
      (most) =>
        `Cancel ${whose(input.employee_name)} leave in Zoho People: ${called(input.type_name, input.id)}, ${days(input)}${saying("reason", input.reason, most)}. The approver can see it`,
      input.account
    ),
  output: Schema.Struct({ id: Id }),
});
