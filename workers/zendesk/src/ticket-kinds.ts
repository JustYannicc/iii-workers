/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What happened to a ticket, from how it stands now, how it was last seen and when Zendesk says its
// status last changed: the list does not say what a ticket was before.
import { Schema } from "effect";

import type { TicketChanged } from "./event-contracts.ts";
import type { Listed } from "./listed-tickets.ts";

/** How a ticket was last seen. */
export const Seen = Schema.Struct({
  at: Schema.String,
  moved: Schema.optionalKey(Schema.String),
  status: Schema.String,
});
export type Seen = typeof Seen.Type;

export const seenAs = ({ at, moved, status }: Listed): Seen =>
  moved === undefined ? { at, status } : { at, moved, status };

/** Whether its status changed since it was seen, or since `from` when it was not. */
const hasMoved = (
  { moved, status }: Listed,
  before: Seen | undefined,
  from: string
) => {
  if (before === undefined) {
    return moved !== undefined && moved >= from;
  }
  return (
    before.status !== status ||
    (moved !== undefined && moved !== before.moved && moved >= before.at)
  );
};

export const kindOf = (
  ticket: Listed,
  {
    before,
    from,
    wasSolved,
  }: {
    readonly before: Seen | undefined;
    readonly from: string;
    readonly wasSolved: boolean;
  }
): TicketChanged["kind"] => {
  const { created, status } = ticket;
  // Any ticket of that age would have been seen, had it been there.
  if (before === undefined && created !== undefined && created >= from) {
    return "created";
  }
  const isMoved = hasMoved(ticket, before, from);
  if (status === "closed") {
    return isMoved || wasSolved ? "closed" : "changed";
  }
  if (status === "solved") {
    return isMoved ? "solved" : "changed";
  }
  return wasSolved ? "reopened" : "changed";
};
