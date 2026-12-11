/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person can do in Zoho People's web app that Zoho's API does not offer. Each has its
// function already, under the name it will keep, with the input and output it will have once its
// route is built, so a caller's code does not change that day; until then it fails with
// NeedsAnotherRoute, naming the route planned for it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Clock,
  Day,
  Failure,
  Id,
  account,
  optional,
  text,
  writes,
} from "../shapes.ts";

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

/** The capability and route of each refusing function, by its id, for its handler. */
export const PLANNED = new Map<string, { capability: string; route: string }>();

const refusing = (spec: {
  id: string;
  does: string;
  capability: string;
  route: string;
}) => {
  PLANNED.set(spec.id, { capability: spec.capability, route: spec.route });
  return {
    ...writes,
    description: `${spec.does} Zoho's API does not offer this: it fails with NeedsAnotherRoute until the planned route, ${spec.route}, is built.`,
    error: Schema.Union([Failure, NeedsAnotherRoute]),
    id: spec.id,
  };
};

const Done = Schema.Struct({ ok: Schema.Literal(true) });

export const startBreak = defineFunction({
  ...refusing({
    capability: "start a break now",
    does: "Starts a break now, as the Break button on Zoho People's home page does.",
    id: "zoho-people::attendance::break-start",
    route: `${BROWSER}: the home page's Break button`,
  }),
  input: Schema.Struct({
    account,
    name: text("The break's name, as the organisation names its breaks."),
  }),
  output: Done,
});

export const endBreak = defineFunction({
  ...refusing({
    capability: "end a break now",
    does: "Ends the running break and resumes work, as Zoho People's home page does.",
    id: "zoho-people::attendance::break-end",
    route: `${BROWSER}: the home page's Resume button`,
  }),
  input: Schema.Struct({ account }),
  output: Done,
});

export const decideRequest = defineFunction({
  ...refusing({
    capability:
      "approve or reject leave, regularization, permission, compensatory-off or leave-grant requests",
    does: "Approves or rejects a request waiting for the person the account signed in as.",
    id: "zoho-people::approvals::decide",
    route: `${BROWSER}: the Approvals page (zoho-people::pages::read shows what waits), or Zoho Flow's Approve record`,
  }),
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
  output: Schema.Struct({ id: Id }),
});

export const withdrawTimesheet = defineFunction({
  ...refusing({
    capability: "withdraw a submitted timesheet",
    does: "Takes a submitted timesheet back from approval, so it can be changed and sent again.",
    id: "zoho-people::timesheets::withdraw",
    route: `${BROWSER}: the timesheet's Withdraw action`,
  }),
  input: Schema.Struct({
    account,
    id: Id.annotate({ description: "The timesheet." }),
  }),
  output: Schema.Struct({ id: Id }),
});

export const cancelLeaveDays = defineFunction({
  ...refusing({
    capability: "cancel some days of a leave and keep the rest",
    does: "Cancels some days of a multi-day leave request and keeps the others.",
    id: "zoho-people::leave::cancel-days",
    route: `${BROWSER}: the leave request's partial cancellation, where the organisation allows it`,
  }),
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
  output: Schema.Struct({ id: Id }),
});

export const changeSetting = defineFunction({
  ...refusing({
    capability:
      "change the organisation's settings (attendance policy, breaks, geo or IP rules, leave types, time tracker rules)",
    does: "Changes one of the organisation's Zoho People settings, for an administrator.",
    id: "zoho-people::admin-settings::update",
    route: `${BROWSER}: the Settings pages, as an administrator`,
  }),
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
  output: Done,
});
