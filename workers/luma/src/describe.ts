// What a person reads on approval-gate's card when an agent asks to act on luma.com for them: one
// line with what happens, on which sign-in, for how much, then the words the page showed, which
// are exactly what the page must show again right before the step that acts, and what the call
// asked for, which the page does not show.
import { implementDescription } from "person-approval";

import {
  describeAccountSettings,
  describeBuy,
  describeCancel,
  describeCheckIn,
  describeFollow,
  describeRegister,
  describeUnfollow,
  settingsChange,
} from "./contracts.ts";
import type { Shown } from "./contracts.ts";
import { fieldsOf } from "./pages.ts";

const pairs = (record: Readonly<Record<string, string | null>>) =>
  Object.entries(record)
    .map(([key, value]) => `${key}: ${value ?? "(nothing)"}`)
    .join("; ");

/** What the person reads on approval-gate's card: what, on which sign-in, for how much. */
const line = (
  what: string,
  input: {
    readonly account?: string | undefined;
    readonly asked: Readonly<Record<string, string>>;
    readonly shows: Shown;
  }
) => {
  const on =
    input.account === undefined
      ? "the default Luma sign-in"
      : `Luma sign-in ${input.account}`;
  const fields = fieldsOf(input.shows);
  const cost =
    fields.total === undefined || fields.total === null
      ? ""
      : `, paying ${fields.total} (checkout's total)`;
  return `${what} as ${on}${cost}. Nothing is done unless luma.com shows exactly these again before it acts (the host, calendar or guest, and checkout's total, right before the click that acts): ${pairs(fields)}. Asked for: ${pairs(input.asked)}`;
};

export const describeRegisterLive = implementDescription(
  describeRegister,
  (input) => line("Register for a free ticket", input)
);
export const describeBuyLive = implementDescription(describeBuy, (input) =>
  line("Buy a ticket and pay with the card or Link saved on Luma", input)
);
export const describeCancelLive = implementDescription(
  describeCancel,
  (input) => line("Cancel this registration", input)
);
export const describeFollowLive = implementDescription(
  describeFollow,
  (input) => line("Follow this calendar", input)
);
export const describeUnfollowLive = implementDescription(
  describeUnfollow,
  (input) => line("Unfollow this calendar", input)
);
export const describeCheckInLive = implementDescription(
  describeCheckIn,
  (input) => line("Check this guest in", input)
);

export const describeAccountSettingsLive = implementDescription(
  describeAccountSettings,
  settingsChange.line
);
