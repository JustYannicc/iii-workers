// What a person reads on approval-gate's card when an agent asks to act on luma.com for them: one
// line with what happens, on which sign-in, for how much, and the words the page showed, which
// are exactly what the call carries.
import { implementDescription } from "person-approval";

import {
  describeBuy,
  describeCancel,
  describeCheckIn,
  describeFollow,
  describeRegister,
  describeUnfollow,
} from "./contracts.ts";
import { ASKED } from "./pages.ts";

/** What the person reads on approval-gate's card: what, on which sign-in, for how much. */
const line = (
  what: string,
  input: {
    readonly account?: string | undefined;
    readonly shows: Readonly<Record<string, string>>;
    readonly total: number;
  }
) => {
  const on =
    input.account === undefined
      ? "the default Luma sign-in"
      : `Luma sign-in ${input.account}`;
  // From the call rather than the page: which event or calendar, how many, the answers, the guest.
  const asked = new Set<string>(ASKED);
  const part = (fromCall: boolean) =>
    Object.entries(input.shows)
      .filter(([key]) => asked.has(key) === fromCall)
      .map(([key, value]) => `${key}: ${value}`)
      .join("; ");
  const cost =
    input.shows.total === undefined ? "" : `, charging ${input.shows.total}`;
  return `${what} as ${on}${cost}. The page shows: ${part(false)}. Asked for: ${part(true)}`;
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
