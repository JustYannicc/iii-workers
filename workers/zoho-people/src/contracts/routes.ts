/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person can do in Zoho People's web app that Zoho's API does not offer. Each has its
// function already, under the name it will keep, with the input and output it will have once its
// route is built, so a caller's code does not change that day; until then it fails with
// NeedsAnotherRoute, naming the route planned for it.
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { Clock, Day, Failure, Id, account, optional, text } from "../shapes.ts";
import { fitted, quoted, whole } from "../words.ts";
import { refused } from "./asking.ts";
import { mayWait, saying } from "./said.ts";

/** What Zoho's API does not offer, and the route that will do it. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `Zoho People's API cannot ${this.capability}. Planned route: ${this.route}. Until it is built, the person does it in Zoho People's web app.`;
  }
}

/** iii's browser worker on Zoho People's own pages, signed in with zoho-people::pages::sign-in. */
export const BROWSER =
  "iii's browser worker on Zoho People's own page, signed in through zoho-people::pages::sign-in";

interface Planned<I, O> {
  readonly capability: string;
  readonly does: string;
  readonly id: string;
  readonly input: Schema.Codec<I, unknown> & {
    readonly fields: Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
  };
  readonly line: (input: I) => string;
  readonly onBehalf?: "administers" | "sends";
  readonly output: Schema.Codec<O, unknown>;
  readonly route: string;
  readonly title: string;
}

/** A function that waits for its route: its contract, its line, and the failure it answers. */
const waiting = <I extends Readonly<Record<string, unknown>>, O>({
  capability,
  does,
  onBehalf = "sends",
  route,
  ...spec
}: Planned<I, O>) => ({
  ...refused({
    ...spec,
    description: `${does} Zoho's API does not offer this: it fails with NeedsAnotherRoute until the planned route, ${route}, is built.`,
    error: Schema.Union([Failure, NeedsAnotherRoute, NeedsPersonApproval]),
    onBehalf,
    refuses: `Zoho People's API cannot ${capability}, and the route through its web app is not built.`,
  }),
  plan: { capability, route },
});

const Done = Schema.Struct({ ok: Schema.Literal(true) });

export const {
  contract: startBreak,
  describe: describeStartBreak,
  plan: START_BREAK,
} = waiting({
  title: "Start a break (not offered)",
  capability: "start a break now",
  does: "Starts a break now, as the Break button on Zoho People's home page does.",
  id: "zoho-people::attendance::break-start",
  input: Schema.Struct({
    account,
    name: text("The break's name, as the organisation names its breaks."),
  }),
  line: ({ account: as, name }) =>
    fitted(
      () =>
        `Start ${name === undefined ? "a break" : `the break ${whole(name)}`} now in Zoho People, on your employer's attendance record`,
      as
    ),
  output: Done,
  route: `${BROWSER}: the home page's Break button`,
});

export const {
  contract: endBreak,
  describe: describeEndBreak,
  plan: END_BREAK,
} = waiting({
  title: "End a break (not offered)",
  capability: "end a break now",
  does: "Ends the running break and resumes work, as Zoho People's home page does.",
  id: "zoho-people::attendance::break-end",
  input: Schema.Struct({ account }),
  line: ({ account: as }) =>
    fitted(
      () =>
        "End your break now in Zoho People, on your employer's attendance record",
      as
    ),
  output: Done,
  route: `${BROWSER}: the home page's Resume button`,
});

export const {
  contract: decideRequest,
  describe: describeDecideRequest,
  plan: DECIDE_REQUEST,
} = waiting({
  title: "Answer a request (not offered)",
  capability:
    "approve or reject leave, regularization, permission, compensatory-off or leave-grant requests",
  does: "Approves or rejects a request waiting for the person the account signed in as.",
  id: "zoho-people::approvals::decide",
  input: Schema.Struct({
    account,
    comment: text("A comment for the person who asked."),
    decision: Schema.Literals(["approved", "rejected"]),
    id: Id.annotate({ description: "The request's id." }),
    kind: Schema.Literals([
      "leave",
      "regularization",
      "permission",
      "compensatory-off",
      "leave-grant",
    ]),
  }),
  line: ({ account: as, comment, decision, id, kind }) =>
    fitted(
      (most) =>
        `${decision === "approved" ? "APPROVE" : "REJECT"} somebody's ${kind} request in Zoho People (${id})${saying("comment", comment, most)}`,
      as
    ),
  output: Schema.Struct({ id: Id }),
  route: `${BROWSER}: the Approvals page (zoho-people::pages::read shows what waits), or Zoho Flow's Approve record`,
});

export const {
  contract: withdrawTimesheet,
  describe: describeWithdrawTimesheet,
  plan: WITHDRAW_TIMESHEET,
} = waiting({
  title: "Withdraw a timesheet (not offered)",
  capability: "withdraw a submitted timesheet",
  does: "Takes a submitted timesheet back from approval, so it can be changed and sent again. zoho-people::timesheets::delete deletes it instead.",
  id: "zoho-people::timesheets::withdraw",
  input: Schema.Struct({
    account,
    id: Id.annotate({ description: "The timesheet." }),
  }),
  line: ({ account: as, id }) =>
    fitted(
      () => `Take the timesheet ${id} back from its approver in Zoho People`,
      as
    ),
  output: Schema.Struct({ id: Id }),
  route: `${BROWSER}: the timesheet's Withdraw action`,
});

export const {
  contract: cancelLeaveDays,
  describe: describeCancelLeaveDays,
  plan: CANCEL_LEAVE_DAYS,
} = waiting({
  title: "Cancel some days of leave (not offered)",
  capability: "cancel some days of a leave and keep the rest",
  does: "Cancels some days of a multi-day leave request and keeps the others.",
  id: "zoho-people::leave::cancel-days",
  input: Schema.Struct({
    account,
    days: Schema.NonEmptyArray(Day).annotate({
      description: "The days to cancel.",
    }),
    id: Id.annotate({
      description: "The leave request, from zoho-people::leave::list.",
    }),
    reason: text("Why, for the approver."),
  }),
  line: ({ account: as, days, id, reason }) =>
    fitted(
      (most) =>
        `Cancel ${days.join(", ")} of the leave request ${id} in Zoho People${saying("reason", reason, most)}. ${mayWait(true)}`,
      as
    ),
  output: Schema.Struct({ id: Id }),
  route: `${BROWSER}: the leave request's partial cancellation, where the organisation allows it`,
});

/**
 * Any setting of the organisation, said in free text: it changes the rules for everybody there, and
 * no approval of one call bounds that (`onBehalf: "administers"`). Never through an agent.
 */
export const {
  contract: changeSetting,
  describe: describeChangeSetting,
  plan: CHANGE_SETTING,
} = waiting({
  title: "Change admin settings (not offered)",
  capability:
    "change the organisation's settings (attendance policy, breaks, geo or IP rules, leave types, time tracker rules)",
  does: "Changes one of the organisation's Zoho People settings, for an administrator.",
  id: "zoho-people::admin-settings::update",
  input: Schema.Struct({
    account,
    area: Schema.Literals([
      "attendance",
      "breaks",
      "restrictions",
      "leave-types",
      "time-tracker",
    ]),
    change: Schema.NonEmptyString.annotate({
      description: "The change, as a person would ask an administrator for it.",
    }),
    effective: optional(
      Day,
      "From which day it applies; at once unless given."
    ),
    start: optional(
      Clock,
      "A time it concerns, such as a shift or break start, as HH:MM."
    ),
  }),
  line: ({ account: as, area, change, effective, start }) =>
    fitted(
      (most) =>
        `Change your organisation's ${area} settings in Zoho People, for EVERYONE in it: ${quoted(change, most)}${start === undefined ? "" : `, at ${start}`}, ${effective === undefined ? "at once" : `from ${effective}`}`,
      as
    ),
  onBehalf: "administers",
  output: Done,
  route: `${BROWSER}: the Settings pages, as an administrator`,
});
