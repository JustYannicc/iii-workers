/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person does in ASVZ that this worker does not do: each has a function anyway, so an
// agent that reaches for it learns why and what route it needs.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { asked } from "person-approval/line";

import { courseLine, membershipLine } from "../account-lines.ts";
import { Failure, NotOffered, NotPossible } from "../failures.ts";
import { account, writes } from "../shapes.ts";

/** Why a function refuses, and the route it would need. */
export interface Plan {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

const PAYMENT =
  "it ends in a payment on ASVZ's payment page, which this worker does not drive.";
const PAYMENT_ROUTE =
  "Connect's signed-in web sessions driving ASVZ's own pages, with the payment held for the person's approval";

const Price = Schema.Struct({
  amount: Schema.NonEmptyString,
  currency: Schema.NonEmptyString,
}).annotate({ description: "What it costs in total." });

/** The input of registerForCourse, and the line the person reads. */
export const courseRegistration = asked(
  Schema.Struct({
    account,
    class_id: Schema.Int.annotate({
      description: "The course's id, the class_id of its lessons.",
    }),
    price: Price,
    title: Schema.NonEmptyString.annotate({
      description: "The course's title.",
    }),
  }),
  courseLine
);

export const registerForCourse = Object.assign(
  defineFunction({
    title: "Book a course (not offered)",
    approvalDescribe: describeId({ id: "asvz::registrations::create" }),
    description: `Registers the member for a paid course. Not offered, so it always fails with NotOffered: ${PAYMENT}`,
    error: Schema.Union([...Failure.members, NeedsPersonApproval, NotOffered]),
    ...writes,
    id: "asvz::registrations::create",
    onBehalf: "spends",
    refuses: PAYMENT,
    input: courseRegistration.input,
    output: Schema.Struct({ registered: Schema.Boolean }),
  }),
  {
    plan: {
      capability: "Registering for a paid course",
      reason: PAYMENT,
      route: PAYMENT_ROUTE,
    } satisfies Plan,
  }
);

/** The input of renewMembership, and the line the person reads. */
export const renewal = asked(
  Schema.Struct({
    account,
    membership: Schema.NonEmptyString.annotate({
      description: "The membership's name.",
    }),
    price: Price,
  }),
  membershipLine
);

export const renewMembership = Object.assign(
  defineFunction({
    title: "Renew a membership (not offered)",
    approvalDescribe: describeId({ id: "asvz::memberships::renew" }),
    description: `Renews, extends or applies for an ASVZ membership. Not offered, so it always fails with NotOffered: ${PAYMENT}`,
    error: Schema.Union([...Failure.members, NeedsPersonApproval, NotOffered]),
    ...writes,
    id: "asvz::memberships::renew",
    onBehalf: "spends",
    refuses: PAYMENT,
    input: renewal.input,
    output: Schema.Struct({ renewed: Schema.Boolean }),
  }),
  {
    plan: {
      capability: "Renewing the membership",
      reason: PAYMENT,
      route: PAYMENT_ROUTE,
    } satisfies Plan,
  }
);

const AT_THE_DOOR =
  "the member shows their card at the entrance, in ASVZ's phone app; an agent is not at the door.";

export const showCard = Object.assign(
  defineFunction({
    title: "Show your card (not offered)",
    description: `Shows the member's ASVZ card to get in. Always fails with NotPossible: ${AT_THE_DOOR}`,
    error: Schema.Union([Failure, NotPossible]),
    id: "asvz::card::show",
    input: Schema.Struct({ account }),
    output: Schema.Struct({ shown: Schema.Boolean }),
    readOnly: true,
  }),
  {
    why: {
      capability: "Showing the membership card at the entrance",
      reason: AT_THE_DOOR,
    },
  }
);
