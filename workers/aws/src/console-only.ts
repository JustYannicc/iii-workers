// What only the AWS console, or the account's root user, does. AWS offers no API for it, or one
// only the root user may call, so no role an agent acts as can do it. Each has a function anyway,
// so an agent that reaches for it learns why and what to do instead. AWS's list of tasks that need
// the root user: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { NotPossible, refuses, refusing } from "./refusals.ts";
import { Failure, signIn as account } from "./shapes.ts";

const inAccount = {
  account,
  aws_account: Schema.String.annotate({
    description: "The AWS account, by its twelve-digit id or its name.",
  }),
};

const Done = Schema.Struct({ done: Schema.Boolean });

export const rootManage = refusing(
  defineFunction({
    ...refuses,
    description:
      "Changes the account's root user: its email address, password, access keys or MFA. Always fails with NotPossible: only the root user does it, in the console.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::root::manage",
    input: Schema.Struct(inAccount),
    output: Done,
  }),
  new NotPossible({
    capability: "Changing the root user",
    instead:
      "the account's owner signs in as the root user in the console. For a member account of an organization with all features, AWS documents the management account or a delegated administrator updating its root email address (StartPrimaryEmailUpdate, finished with a code sent to the new address) and removing its root password, access keys and MFA (centralized root access).",
    reason:
      "AWS requires root credentials to change a standalone account's email address, root password and root access keys; no role an agent acts as is the root user, and whether a script in AWS's sandbox can act as a member account's root session AWS does not document.",
  })
);

export const accountClose = refusing(
  defineFunction({
    ...refuses,
    description:
      "Closes an AWS account. Always fails with NotPossible: a standalone or management account is closed only in the console.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::account::close",
    input: Schema.Struct(inAccount),
    output: Done,
  }),
  new NotPossible({
    capability: "Closing a standalone or management account",
    instead:
      "the root user closes it in the console. A member account of an organization: a role in the management account or a delegated administrator allowed organizations:CloseAccount, with aws::script::run and the person's approval.",
    reason:
      "AWS documents closing a standalone account only in the console, with root credentials, and Organizations' CloseAccount cannot close the management account.",
  })
);

export const billingAccess = refusing(
  defineFunction({
    ...refuses,
    description:
      "Turns on IAM users' and roles' access to the Billing and Cost Management console. Always fails with NotPossible: only the root user does it.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::billing::access",
    input: Schema.Struct(inAccount),
    output: Done,
  }),
  new NotPossible({
    capability: "Turning on IAM access to billing",
    instead:
      "the root user turns it on in the console's account settings; once it is on, a role with billing permissions reads costs through aws::script::run.",
    reason: "AWS lists it among the tasks that need root credentials.",
  })
);

export const paymentMethodsChange = refusing(
  defineFunction({
    ...refuses,
    description:
      "Adds, changes or removes a payment method. Always fails with NotPossible: AWS has no API that changes one.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::payment-methods::change",
    input: Schema.Struct(inAccount),
    output: Done,
  }),
  new NotPossible({
    capability: "Changing payment methods",
    instead:
      "the person changes them in the Billing console. Reading them is AWS's ListPaymentInstruments and GetPaymentInstrument, through aws::script::run as a role allowed to.",
    reason:
      "AWS documents ListPaymentInstruments and GetPaymentInstrument as API operations, and creating, updating and deleting a payment instrument as permission-only actions that no API operation invokes.",
  })
);

export const supportPlan = refusing(
  defineFunction({
    ...refuses,
    description:
      "Changes the account's AWS Support plan. Always fails with NotPossible: AWS documents it only in the console.",
    error: Schema.Union([Failure, NotPossible]),
    id: "aws::support::plan",
    input: Schema.Struct(inAccount),
    output: Done,
  }),
  new NotPossible({
    capability: "Changing the support plan",
    instead:
      "the person changes it in the Support plans console. Support cases are AWS's Support API, through aws::script::run, on a Business Support+, Enterprise Support or Unified Operations plan.",
    reason:
      "AWS documents changing a support plan in the Support Plans console only.",
  })
);
