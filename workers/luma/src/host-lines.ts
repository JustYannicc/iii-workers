// The line a person approves for what a host does on Luma's API. The contracts hold a call to them:
// one whose line would not show all of it is refused, but for a long guest list, which is counted: such
// a call runs only when the person was shown all of it. An address says what is odd about it.
import {
  address,
  approvalLine,
  asAddresses,
  cut,
  elseTotals,
  exact,
  joined,
  line,
  moment,
  named,
  nothing,
  own,
} from "person-approval/line";

interface OnEvent {
  readonly account?: string | undefined;
  readonly event_id: string;
  readonly event_name: string;
  readonly start_at: string;
}

/** The event as the person knows it: its name and when it starts. */
const eventOf = ({ event_name, start_at }: OnEvent) =>
  line`the Luma event ${cut(event_name)} of ${moment(start_at)}`;

const refunds = (paid: boolean, refund: boolean | undefined) => {
  if (!paid) {
    return own("Nobody paid for it");
  }
  return refund === true
    ? own("Everybody who paid by card is refunded, crypto is not")
    : own("Those who paid are NOT refunded");
};

export const cancelLine = (
  input: OnEvent & {
    readonly guest_count: number;
    readonly paid: boolean;
    readonly refund?: boolean | undefined;
  }
) =>
  approvalLine(
    // Luma emails the guests of an event that has ended only when it refunds them.
    line`Cancel ${eventOf(input)} for good: it is deleted, and guests (${input.guest_count} going) are told, ${input.paid ? own("after its end only if refunded") : own("but not after its end")}. ${refunds(input.paid, input.refund)}`,
    { account: input.account, id: input.event_id }
  );

const AS = {
  approved: "as going",
  pending_approval: "as waiting for approval",
  waitlist: "on the waitlist",
} as const;

export const addGuestsLine = (
  input: OnEvent & {
    readonly guests: readonly {
      readonly email: string;
      readonly name?: string | undefined;
    }[];
    readonly notify?: boolean | undefined;
    readonly status?: keyof typeof AS | undefined;
    readonly ticket_type?:
      | { readonly id: string; readonly name: string }
      | undefined;
  }
) => {
  const people = input.guests.map(({ email, name }) =>
    name === undefined
      ? address(email)
      : line`${address(email)} as ${exact(name)}`
  );
  const ticket =
    input.ticket_type === undefined
      ? nothing
      : line`, ticket ${exact(input.ticket_type.name)}`;
  const told =
    input.notify === false ? own("sends them nothing") : own("tells them");
  const where = line`on the list of ${eventOf(input)}, ${own(AS[input.status ?? "approved"])}${ticket}. Luma ${told}`;
  return elseTotals(
    approvalLine(line`Put ${joined(people)} ${where}`, {
      account: input.account,
      id: input.event_id,
    }),
    {
      actsFor: { account: input.account },
      always: line`Put them ${where}`,
      parts: [
        asAddresses(
          named(
            input.guests.map(({ email }) => email),
            "guest"
          )
        ),
      ],
    }
  );
};
