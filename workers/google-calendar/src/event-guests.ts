// The guests of an event through a change that names some of them. Google takes the whole list, so
// it is made from the one the event has, and its answer is held against who was to stay.
import { responseOf } from "./google.ts";
import type { GoogleEvent } from "./google.ts";

export type Guests = NonNullable<GoogleEvent["attendees"]>;

export interface GuestChanges {
  readonly add_guests?: readonly string[];
  readonly add_optional_guests?: readonly string[];
  readonly make_optional?: readonly string[];
  readonly make_required?: readonly string[];
  readonly remove_guests?: readonly string[];
}

const lowercased = (emails: readonly string[] | undefined) =>
  new Set((emails ?? []).map((email) => email.toLowerCase()));

/**
 * The guests from then on, those kept with their answers; undefined when the call changes none, and
 * null when it adds one who is there or changes one who is not, or Google hides some: sending the
 * list back would take those off.
 */
export const guestsThen = (current: GoogleEvent, changes: GuestChanges) => {
  const added = [
    ...(changes.add_guests ?? []).map((email) => ({ email })),
    ...(changes.add_optional_guests ?? []).map((email) => ({
      email,
      optional: true,
    })),
  ];
  const optional = lowercased(changes.make_optional);
  const required = lowercased(changes.make_required);
  const removed = lowercased(changes.remove_guests);
  const touched = [...optional, ...required, ...removed];
  if (added.length + touched.length === 0) {
    return;
  }
  const now = current.attendees ?? [];
  const there = lowercased(now.flatMap(({ email }) => email ?? []));
  const isSo =
    current.attendeesOmitted !== true &&
    touched.every((email) => there.has(email)) &&
    !added.some(({ email }) => there.has(email.toLowerCase()));
  if (!isSo) {
    return null;
  }
  const kept = now.flatMap((guest) => {
    const email = guest.email?.toLowerCase() ?? "";
    if (removed.has(email)) {
      return [];
    }
    const changes_it = optional.has(email) || required.has(email);
    return [changes_it ? { ...guest, optional: optional.has(email) } : guest];
  });
  return [...kept, ...added];
};

const emailsOf = (guests: Guests) =>
  lowercased(guests.map(({ email = "" }) => email));

/**
 * The guests a change was to keep and Google's answer no longer has, or has without the answer they
 * had given; null when it leaves out who is on the event.
 */
export const lostBy = (
  before: GoogleEvent,
  sent: Guests,
  after: GoogleEvent
) => {
  const now = after.attendees ?? [];
  const isTold =
    after.attendeesOmitted !== true &&
    (after.attendees !== undefined || sent.length === 0) &&
    [...sent, ...now].every(({ email }) => email !== undefined);
  if (!isTold) {
    return null;
  }
  const kept = emailsOf(sent);
  const then = new Map(
    now.map((guest) => [guest.email?.toLowerCase(), guest.responseStatus])
  );
  return (before.attendees ?? []).flatMap(({ email = "", responseStatus }) => {
    const who = email.toLowerCase();
    const had = responseOf(responseStatus);
    const isReset =
      had !== null && had !== "needsAction" && then.get(who) !== responseStatus;
    return kept.has(who) && (!then.has(who) || isReset)
      ? [{ email, response_now: responseOf(then.get(who)), response_was: had }]
      : [];
  });
};
