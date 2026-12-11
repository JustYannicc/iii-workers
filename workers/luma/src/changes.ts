/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What changed between two looks, as plain data: no engine, no Luma. A look turns what it read into
// `Seen` records keyed by event id (and, for guests, a `Mark` by guest id: only their status and
// check-in are kept between looks); these functions compare a look with the last one, say which
// luma::on-change events to raise, and what to keep for the next look.
import { Schema } from "effect";

import { ApprovalStatus } from "./contracts.ts";
import type { Change, FeedEvent, Seen, SeenGuest } from "./contracts.ts";
import type { Event, Guest } from "./contracts/shapes.ts";

export type Seens = Readonly<Record<string, Seen>>;

/** What a look keeps of a guest: nothing that says who they are. */
export const Mark = Schema.Struct({
  checked_in: Schema.Boolean,
  status: ApprovalStatus,
});
export type Mark = typeof Mark.Type;

/** One change, before its source, account and time are put on it. */
export type Found = Omit<Change, "account" | "seen_at" | "source">;

/** Kept of an event read from Luma's API. */
export const seenOfEvent = (event: Event): Seen => ({
  end_at: event.end_at,
  id: event.id,
  name: event.name,
  place:
    event.geo_address_json?.full_address ??
    event.geo_address_json?.address ??
    event.meeting_url ??
    null,
  registration_open: event.registration_open ?? null,
  spots_remaining: event.spots_remaining ?? null,
  start_at: event.start_at,
  url: event.url ?? null,
  waitlist:
    event.waitlist_status === undefined
      ? null
      : event.waitlist_status === "enabled",
});

/** Kept of an event read from a feed, which knows nothing of registration. */
export const seenOfFeed = (event: FeedEvent): Seen => ({
  end_at: event.end_at,
  id: event.event_id ?? event.uid,
  name: event.name,
  place: event.location,
  registration_open: null,
  spots_remaining: null,
  start_at: event.start_at,
  url: event.url,
  waitlist: null,
});

export const seenOfGuest = (guest: Guest): SeenGuest => ({
  checked_in: guest.event_tickets.some(
    (ticket) => (ticket.checked_in_at ?? null) !== null
  ),
  email: guest.user_email,
  id: guest.id,
  name: guest.user_name ?? null,
  status: guest.approval_status,
});

export const markOf = (guest: SeenGuest): Mark => ({
  checked_in: guest.checked_in,
  status: guest.status,
});

export const byId = <A extends { readonly id: string }>(items: readonly A[]) =>
  Object.fromEntries(items.map((item) => [item.id, item]));

const found = (
  kind: Found["kind"],
  event: Seen,
  rest: Partial<Omit<Found, "kind" | "event">> = {}
): Found => ({
  before: null,
  event,
  fields: [],
  guest: null,
  guest_before: null,
  kind,
  ...rest,
});

/** A place counts as free when there is no limit, or at least one is left. */
const hasRoom = (seen: Seen) =>
  seen.spots_remaining === null || seen.spots_remaining > 0;

/** What changed on one event seen twice. */
export const eventChanges = (before: Seen, after: Seen): Found[] => {
  const out: Found[] = [];
  const fields: Found["fields"][number][] = [];
  if (before.name !== after.name) {
    fields.push("name");
  }
  if (
    Date.parse(before.start_at) !== Date.parse(after.start_at) ||
    (before.end_at === null ? null : Date.parse(before.end_at)) !==
      (after.end_at === null ? null : Date.parse(after.end_at))
  ) {
    fields.push("time");
  }
  if ((before.place ?? "") !== (after.place ?? "")) {
    fields.push("place");
  }
  if (fields.length > 0) {
    out.push(found("event.changed", after, { before, fields }));
  }
  if (before.registration_open === false && after.registration_open === true) {
    out.push(found("registration.opened", after, { before }));
  } else if (
    before.registration_open === true &&
    after.registration_open === false
  ) {
    out.push(found("registration.closed", after, { before }));
  }
  // Full before, room now, with registration open: someone can take the place.
  if (
    before.spots_remaining !== null &&
    before.spots_remaining <= 0 &&
    hasRoom(after) &&
    after.registration_open !== false
  ) {
    out.push(found("spot.freed", after, { before }));
  }
  return out;
};

export interface SourceOptions {
  /** What an event leaving the source means; event.canceled unless given. */
  readonly gone?: "event.canceled" | "event.left";
  /** The last start a paged read covered, when it stopped before the end; null when it did not. */
  readonly horizon?: string | null;
}

/**
 * What changed across a source's events (added, changed, gone), and what to keep. An event that is
 * gone counts only when it had not started by `now`, since feeds and lists drop past events; it is
 * `gone` (event.canceled, or event.left for the person's own feed, where leaving the list may also
 * mean they cancelled or were declined). A read cut short by paging speaks for events up to
 * `horizon` only: one starting later and not read is not gone, and is kept as it was.
 */
export const sourceChanges = (
  before: Seens,
  after: Seens,
  now: Date,
  options: SourceOptions = {}
): { readonly found: Found[]; readonly next: Seens } => {
  const gone = options.gone ?? "event.canceled";
  const horizon =
    options.horizon === undefined || options.horizon === null
      ? Number.POSITIVE_INFINITY
      : Date.parse(options.horizon);
  const out: Found[] = [];
  const next: Record<string, Seen> = { ...after };
  for (const [id, seen] of Object.entries(after)) {
    const last = before[id];
    out.push(
      ...(last === undefined
        ? [found("event.added", seen)]
        : eventChanges(last, seen))
    );
  }
  for (const [id, last] of Object.entries(before)) {
    const start = Date.parse(last.start_at);
    if (after[id] !== undefined) {
      continue;
    }
    if (start > horizon) {
      next[id] = last;
    } else if (start > now.getTime()) {
      out.push(found(gone, last, { before: last }));
    }
  }
  return { found: out, next };
};

/** One watched event: what changed, or cancelled when Luma no longer has it. */
export const watchedEventChanges = (
  before: Seen | undefined,
  after: Seen | undefined
): Found[] => {
  // Not there last time (it was not found then): nothing to compare it with.
  if (before === undefined) {
    return [];
  }
  return after === undefined
    ? [found("event.canceled", before, { before })]
    : eventChanges(before, after);
};

/** What changed on an event's guest list: someone registered, or a guest's status or check-in. */
export const guestChanges = (
  event: Seen,
  before: Readonly<Record<string, Mark>>,
  after: Readonly<Record<string, SeenGuest>>
): Found[] => {
  const out: Found[] = [];
  for (const [id, guest] of Object.entries(after)) {
    const last = before[id];
    if (last === undefined) {
      // An invitation or an unfinished checkout is not a registration yet.
      if (guest.status !== "invited" && guest.status !== "session") {
        out.push(found("guest.registered", event, { guest }));
      }
    } else if (
      last.status !== guest.status ||
      last.checked_in !== guest.checked_in
    ) {
      const kind =
        (last.status === "invited" || last.status === "session") &&
        guest.status !== "invited" &&
        guest.status !== "session" &&
        guest.status !== "declined"
          ? "guest.registered"
          : "guest.updated";
      out.push(
        found(kind, event, { guest, guest_before: { ...guest, ...last } })
      );
    }
  }
  return out;
};
