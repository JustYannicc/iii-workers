// The lines a person approves for changes to their account at ASVZ. Every value is whole: an
// address, a number or a name may differ from another only at its end.
import { Predicate } from "effect";
import type { Schema } from "effect";
import {
  approvalLine,
  cutName,
  exact,
  line,
  moment,
  nothing,
  own,
} from "person-approval/line";

type Json = typeof Schema.Json.Type;
interface AsAccount {
  readonly account?: string | undefined;
}

export interface FieldChange {
  readonly field: string;
  readonly now: Json;
  readonly to: Json;
}

/** Whether a field that holds this is empty to the person. */
const isEmpty = (value: Json) => value === null || value === "";

/** A value as the person reads it: a text in quotes, a yes or no as one, anything else as it is. */
const valueOf = (value: Json) => {
  if (isEmpty(value)) {
    return own("nothing");
  }
  if (Predicate.isBoolean(value)) {
    return value ? own("yes") : own("no");
  }
  if (Predicate.isNumber(value)) {
    return line`${value}`;
  }
  return exact(Predicate.isString(value) ? value : JSON.stringify(value));
};

const changeOf = ({ field, now, to }: FieldChange) =>
  isEmpty(to)
    ? line`${exact(field)} is emptied, it was ${valueOf(now)}`
    : line`${exact(field)} from ${valueOf(now)} to ${valueOf(to)}`;

export const profileLine = (
  input: AsAccount & {
    readonly changes: readonly FieldChange[];
    readonly kept?:
      | { readonly field: string; readonly text: string }
      | undefined;
  }
) => {
  let changes = nothing;
  for (const [index, change] of input.changes.entries()) {
    changes =
      index === 0 ? changeOf(change) : line`${changes}; ${changeOf(change)}`;
  }
  const whose =
    input.kept === undefined
      ? nothing
      : line` whose ${exact(input.kept.field)} is ${exact(input.kept.text)}`;
  return approvalLine(line`Change the ASVZ profile${whose}: ${changes}`, {
    account: input.account,
  });
};

export const leaveWaitlistLine = (
  input: AsAccount & {
    readonly registration_id: string;
    readonly starts: string | null;
    readonly title: string | null;
  }
) => {
  const course =
    input.title === null
      ? own("a course without a name")
      : cutName(input.title);
  const starts =
    input.starts === null
      ? nothing
      : line`, which starts ${moment(input.starts)}`;
  return approvalLine(
    line`Leave the ASVZ waiting list for ${course}${starts}. ASVZ then no longer emails when a place is free. This worker cannot join the list again`,
    { account: input.account, id: input.registration_id }
  );
};

interface Price {
  readonly amount: string;
  readonly currency: string;
}
const costs = ({ amount, currency }: Price) => exact(`${amount} ${currency}`);

export const pictureLine = (input: AsAccount) =>
  approvalLine(own("Replace the ASVZ profile picture, which ASVZ then sees"), {
    account: input.account,
  });

export const courseLine = (
  input: AsAccount & {
    readonly class_id: number;
    readonly price: Price;
    readonly title: string;
  }
) =>
  approvalLine(
    line`Register for the ASVZ course ${cutName(input.title)} and pay ${costs(input.price)}`,
    { account: input.account, id: input.class_id }
  );

export const membershipLine = (
  input: AsAccount & { readonly membership: string; readonly price: Price }
) =>
  approvalLine(
    line`Take the ASVZ membership ${cutName(input.membership)} and pay ${costs(input.price)}`,
    { account: input.account }
  );
