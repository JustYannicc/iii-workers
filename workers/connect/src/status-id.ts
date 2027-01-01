// The id of an account's status: made when the status changes and kept until it changes again, so
// connect::accounts::on-changed names the same change alike however often it tells of it.
import { randomUUID } from "node:crypto";

import type { AccountEvent, AccountStatus } from "./contracts.ts";

interface WithStatus {
  readonly status: typeof AccountStatus.Type;
  readonly status_id?: string | undefined;
}

/**
 * A record as it is written over `stored`: with the id its status has there, or a new one when the
 * status is another or there was no record. What `next` carries itself may be from an older read, so
 * it counts only where nothing is stored.
 */
export const withStatusId = <R extends WithStatus>(next: R, stored?: R): R => {
  const kept =
    stored === undefined || stored.status === next.status
      ? (stored ?? next).status_id
      : undefined;
  return { ...next, status_id: kept ?? randomUUID() };
};

/**
 * The event_id of telling that an account has this status, from its record as it is stored; for a
 * removal, as it was stored last. One that has moved on since, or is from before these ids, cannot
 * name the change: the id is then this event's alone.
 */
export const eventIdOf = (
  record: WithStatus | undefined,
  status: AccountEvent["status"]
): string => {
  if (record?.status_id === undefined) {
    return randomUUID();
  }
  if (status === "removed") {
    return `${record.status_id}/removed`;
  }
  return record.status === status ? record.status_id : randomUUID();
};
