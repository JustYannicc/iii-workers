// Raising and cancelling the requests beside leave: each goes to the person's approver, so it runs
// only on the person's approval of exactly that call.
import { Schema } from "effect";

import { inMinutes } from "../dates.ts";
import {
  Clock,
  Day,
  Hours,
  Id,
  account,
  employee_name,
  nameNow,
  optional,
  text,
} from "../shapes.ts";
import { fittedOrBrief, whole } from "../words.ts";
import { AskFailure, asking } from "./asking.ts";
import { called, days, goesTo, mayWait, saying, whose } from "./said.ts";

const COUNTS =
  "It goes to the person's approver, or may count at once where the organisation set none.";
const HELD =
  "An approved one may wait for the approver to agree. Nothing is cancelled when the request reads otherwise or is somebody else's than the call says.";

const range = {
  from: Day.annotate({ description: "The first day, as YYYY-MM-DD." }),
  to: Day.annotate({ description: "The last day, included, as YYYY-MM-DD." }),
};
const inOrder = ({ from, to }: { from: string; to: string }) =>
  to >= from ? undefined : "to must not come before from";

const Ok = Schema.Struct({ ok: Schema.Literal(true) });
const byId = {
  account,
  employee_name,
  id: Id.annotate({ description: "The request's id, from its list." }),
};
/** Requests whose cancelling Zoho wants the form they were raised on named too. */
const byForm = {
  ...byId,
  form_id: Id.annotate({
    description: "The request's form_id, from its list.",
  }),
};
const onRecord = (input: { readonly form_id: string; readonly id: string }) =>
  `(${input.id}, form ${input.form_id})`;

// Working from home ---------------------------------------------------------------------------

export const {
  contract: createRemoteWork,
  describe: describeCreateRemoteWork,
} = asking({
  title: "Ask to work from home",
  description: `Asks to work from home over a range of at most 31 days, as Remote Work Requests in Zoho People does. ${COUNTS}`,
  error: AskFailure,
  id: "zoho-people::remote-work::create",
  input: Schema.Struct({
    account,
    ...range,
    description: optional(
      Schema.String.check(Schema.isMaxLength(1000)),
      "Why, for the approver; some organisations require it."
    ),
    reason: optional(
      Schema.String.check(Schema.isMaxLength(200)),
      "One of the organisation's own work-from-home reasons; some require it."
    ),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Ask in Zoho People to work from home, ${days(input)}${saying("reason", input.reason, most)}${saying("saying", input.description, most)}. ${goesTo(isBrief)}`,
      input.account
    ),
  output: Ok,
  wrong: inOrder,
});

export const {
  contract: cancelRemoteWork,
  describe: describeCancelRemoteWork,
} = asking({
  title: "Cancel a day worked from home",
  description: `Cancels a work-from-home request. ${HELD}`,
  error: AskFailure,
  id: "zoho-people::remote-work::cancel",
  input: Schema.Struct({
    ...byId,
    ...range,
    reason: optional(
      Schema.String.check(Schema.isMaxLength(500)),
      "Why; some organisations require it."
    ),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Cancel ${whose(input.employee_name, most)} work-from-home request in Zoho People, ${days(input)} (${input.id})${saying("reason", input.reason, most)}. ${mayWait(isBrief)}`,
      input.account
    ),
  output: Ok,
});

// On duty ---------------------------------------------------------------------------------------

/** Zoho's page gives no default for which part of the day it is, so the person reads that none was said. */
const unsaid = (part: "half" | "quarter" | "whole" | undefined) =>
  part === undefined || part === "whole" ? "" : `, which ${part} not said`;

export const { contract: createOnDuty, describe: describeCreateOnDuty } =
  asking({
    title: "Ask to work away from the office",
    description: `Asks to be on duty away from the office over a range, as whole, half or quarter days, or between two times each day. ${COUNTS}`,
    error: AskFailure,
    id: "zoho-people::duty-requests::create",
    input: Schema.Struct({
      account,
      ...range,
      end: optional(
        Clock,
        "When it ends each day, with start, for on duty by the hour."
      ),
      half: optional(
        Schema.Literals(["first", "second"]),
        "Which half, for half days."
      ),
      part: optional(
        Schema.Literals(["whole", "half", "quarter"]),
        "How much of each day; whole unless given. Not with start and end."
      ),
      start: optional(
        Clock,
        "When it starts each day, with end, for on duty by the hour."
      ),
      type_id: Id.annotate({
        description:
          "The on-duty type, from zoho-people::duty-requests::types.",
      }),
      type_name: nameNow("on-duty type"),
    }),
    line: (input) => {
      const share =
        input.start === undefined
          ? `${input.half === undefined ? "" : `${input.half} `}${input.part ?? "whole"} days${input.half === undefined ? unsaid(input.part) : ""}`
          : `${input.start}-${input.end} each day`;
      return fittedOrBrief(
        (most, isBrief) =>
          `Ask in Zoho People to be on duty away from the office: ${called(input.type_name, input.type_id)}, ${days(input)}, ${share}. ${goesTo(isBrief)}`,
        input.account
      );
    },
    output: Ok,
    wrong: (input) => {
      const byHour = input.start !== undefined || input.end !== undefined;
      if (byHour && (input.start === undefined || input.end === undefined)) {
        return "start and end go together";
      }
      if (byHour && (input.part !== undefined || input.half !== undefined)) {
        return "give part and half, or start and end, not both";
      }
      if (input.half !== undefined && input.part !== "half") {
        return "half says which half of half days: give part half with it";
      }
      if (byHour && (input.end ?? "") <= (input.start ?? "")) {
        return "end must come after start";
      }
      return inOrder(input);
    },
  });

export const { contract: cancelOnDuty, describe: describeCancelOnDuty } =
  asking({
    title: "Cancel a request for work away",
    description: `Cancels an on-duty request. ${HELD}`,
    error: AskFailure,
    id: "zoho-people::duty-requests::cancel",
    input: Schema.Struct({
      ...byForm,
      ...range,
      type_name: nameNow("on-duty type"),
    }),
    line: (input) =>
      fittedOrBrief(
        (most, isBrief) =>
          `Cancel ${whose(input.employee_name, most)} on-duty request in Zoho People: ${whole(input.type_name)}, ${days(input)} ${onRecord(input)}. ${mayWait(isBrief)}`,
        input.account
      ),
    output: Ok,
  });

// Hourly permission -----------------------------------------------------------------------------

export const {
  contract: createPermission,
  describe: describeCreatePermission,
} = asking({
  title: "Ask for a short absence",
  description: `Applies for an hourly permission, a short absence within a day. ${COUNTS}`,
  error: AskFailure,
  id: "zoho-people::permissions::create",
  input: Schema.Struct({
    account,
    date: Day,
    from: Clock,
    reason: text("Why, for the approver."),
    to: Clock,
    type_id: Id.annotate({
      description: "The permission type, from zoho-people::permissions::types.",
    }),
    type_name: nameNow("permission type"),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Ask in Zoho People for an hourly permission: ${called(input.type_name, input.type_id)}, ${input.date} ${input.from}-${input.to}${saying("reason", input.reason, most)}. ${goesTo(isBrief)}`,
      input.account
    ),
  output: Ok,
  wrong: ({ from, to }) => (to > from ? undefined : "to must come after from"),
});

export const {
  contract: cancelPermission,
  describe: describeCancelPermission,
} = asking({
  title: "Cancel a short absence",
  description: `Cancels an hourly-permission request. ${HELD}`,
  error: AskFailure,
  id: "zoho-people::permissions::cancel",
  input: Schema.Struct({
    ...byForm,
    date: Day.annotate({
      description: "Its day, as zoho-people::permissions::list gives it.",
    }),
    from: Clock.annotate({
      description: "When it starts, as HH:MM, as that list gives it.",
    }),
    to: Clock.annotate({
      description: "When it ends, as HH:MM, as that list gives it.",
    }),
    type_name: nameNow("permission type"),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Cancel ${whose(input.employee_name, most)} hourly permission in Zoho People: ${whole(input.type_name)}, ${input.date} ${input.from}-${input.to} ${onRecord(input)}. ${mayWait(isBrief)}`,
      input.account
    ),
  output: Ok,
});

// Compensatory off ------------------------------------------------------------------------------

export const { contract: createCompOff, describe: describeCreateCompOff } =
  asking({
    title: "Ask for time off for a day worked",
    description: `Asks for compensatory off for a day worked that was not a working day. ${COUNTS}`,
    error: AskFailure,
    id: "zoho-people::comp-off::create",
    input: Schema.Struct({
      account,
      expires: optional(
        Day,
        "When the time off should run out, where the organisation lets the person say; as the organisation set unless given."
      ),
      hours: optional(
        Hours,
        "How long was worked, for compensatory off in hours. Not with part."
      ),
      part: optional(
        Schema.Literals(["whole", "half", "quarter"]),
        "How much of a day was worked, for compensatory off in days; whole unless hours is given."
      ),
      reason: text("Why, for the approver."),
      worked: Day.annotate({ description: "The day worked, as YYYY-MM-DD." }),
      worked_from: optional(Clock, "When work started that day."),
      worked_to: optional(Clock, "When work ended that day."),
    }),
    line: (input) => {
      const long =
        input.hours === undefined
          ? `a ${input.part ?? "whole"} day`
          : `${inMinutes(input.hours)} hours`;
      const parts = [
        input.worked_from === undefined ? "" : ` from ${input.worked_from}`,
        input.worked_to === undefined ? "" : ` until ${input.worked_to}`,
        // https://help.zoho.com/portal/en/kb/people/administrator-guide/leave/settings/articles/compensatory-off-management
        `, to expire ${input.expires ?? "as your organisation set"}`,
      ].join("");
      return fittedOrBrief(
        (most, isBrief) =>
          `Ask in Zoho People for compensatory off: ${long} worked on ${input.worked}${parts}${saying("reason", input.reason, most)}. ${goesTo(isBrief)}`,
        input.account
      );
    },
    output: Schema.Struct({ id: Id }),
    wrong: (input) => {
      const { hours, part } = input;
      if (hours !== undefined && part !== undefined) {
        return "give part or hours, not both";
      }
      return hours !== undefined && (hours <= 0 || hours > 24)
        ? "hours are more than 0 and at most 24"
        : undefined;
    },
  });

export const { contract: cancelCompOff, describe: describeCancelCompOff } =
  asking({
    title: "Cancel time off for a day worked",
    description: `Cancels a compensatory-off request. ${HELD}`,
    error: AskFailure,
    id: "zoho-people::comp-off::cancel",
    input: Schema.Struct({
      ...byId,
      worked: Day.annotate({
        description: "The day worked, as zoho-people::comp-off::list gives it.",
      }),
    }),
    line: (input) =>
      fittedOrBrief(
        (most, isBrief) =>
          `Cancel ${whose(input.employee_name, most)} compensatory-off request in Zoho People for ${input.worked} worked (${input.id}). ${mayWait(isBrief)}`,
        input.account
      ),
    output: Ok,
  });

// Leave grants ----------------------------------------------------------------------------------

export const { contract: createGrant, describe: describeCreateGrant } = asking({
  title: "Ask for extra leave",
  description: `Asks for a leave grant: extra days or hours of a grant leave type. ${COUNTS}`,
  error: AskFailure,
  id: "zoho-people::leave-grants::create",
  input: Schema.Struct({
    account,
    count: Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description: "Days or hours asked for.",
    }),
    effective: Day.annotate({
      description: "From when it should count, as YYYY-MM-DD.",
    }),
    reason: text("Why, for the approver."),
    type_id: Id.annotate({
      description: "The grant leave type, from zoho-people::leave::balance.",
    }),
    type_name: nameNow("leave type"),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Ask in Zoho People for extra leave: ${input.count} (days or hours, as its type counts) of ${called(input.type_name, input.type_id)} from ${input.effective}${saying("reason", input.reason, most)}. ${goesTo(isBrief)}`,
      input.account
    ),
  output: Schema.Struct({ id: Id }),
});

export const { contract: cancelGrant, describe: describeCancelGrant } = asking({
  title: "Cancel a request for extra leave",
  description: `Cancels a leave-grant request. ${HELD}`,
  error: AskFailure,
  id: "zoho-people::leave-grants::cancel",
  input: Schema.Struct({
    ...byId,
    count: Schema.Finite.annotate({
      description:
        "Its days or hours, as zoho-people::leave-grants::list gives them.",
    }),
    effective: Day.annotate({
      description:
        "From when it counts, as zoho-people::leave-grants::list gives it.",
    }),
    type_name: nameNow("leave type"),
  }),
  line: (input) =>
    fittedOrBrief(
      (most, isBrief) =>
        `Cancel ${whose(input.employee_name, most)} request for extra leave in Zoho People: ${input.count} of ${called(input.type_name, input.id)} from ${input.effective}. ${mayWait(isBrief)}`,
      input.account
    ),
  output: Ok,
});
