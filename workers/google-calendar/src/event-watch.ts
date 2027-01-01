/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// An event created, changed or cancelled in one calendar, as the iii event
// `google-calendar::on-event-changed`. Google pushes changes only to a public HTTPS address, which
// an engine kept off the internet does not have, so the worker asks Calendar what changed since its
// sync token (https://developers.google.com/workspace/calendar/api/guides/sync), one page per
// tick, while something observes the event.
import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, PollFailed, refusedPoll } from "iii-effect-adapters/changes";
import type { RestartReason } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { onAccountRemoved } from "./contracts.ts";
import { eventWatching } from "./event-watch-one.ts";
import { eventsAt } from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { eventChanged } from "./watch-contracts.ts";
import type { EventChange } from "./watch-contracts.ts";

// What a sync page says about each event, as far as the event needs it. Titles, places, guests
// and descriptions stay out: a subscriber reads the event with google-calendar::events::get.
const SyncedEvent = Schema.Struct({
  created: Schema.optionalKey(Schema.String),
  id: Schema.String,
  recurringEventId: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
});

const SyncPage = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(SyncedEvent)),
  // Google's time of the calendar's last change: the first look's starting time.
  updated: Schema.optionalKey(Schema.String),
  nextPageToken: Schema.optionalKey(Schema.String),
  nextSyncToken: Schema.optionalKey(Schema.String),
});

// The same for every page of a sync, since Google wants each asked for alike: a token made with one
// set of parameters is not followed with another. What an answer brings is what the schemas above
// read, and no more.
const ASKED = {
  fields:
    "updated,nextPageToken,nextSyncToken,items(id,status,created,updated,recurringEventId)",
  maxResults: 2500,
};

// Where the watch stands, for one account and calendar: still reading every event to get a sync
// token (`reading`), or following changes from a token (`following`). Before the watch asked for
// fields these were `full` and `sync`: a token from then does not read here, nor one of now there,
// so either way the watch starts again from now. Beside that: a page token mid-way through either;
// and the newest time Google recorded, to tell an event created since from one that changed.
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    account: Schema.String,
    calendar: Schema.String,
    page: Schema.optionalKey(Schema.String),
    phase: Schema.Literals(["reading", "following"]),
    since: Schema.String,
    token: Schema.optionalKey(Schema.String),
  })
);
type Cursor = typeof Cursor.Type;

const GONE = 410;

const newest = (
  events: readonly (typeof SyncedEvent.Type)[],
  since: string
) => {
  let latest = since;
  for (const { updated } of events) {
    if (
      updated !== undefined &&
      (latest === "" || Date.parse(updated) > Date.parse(latest))
    ) {
      latest = updated;
    }
  }
  return latest;
};

/** What happened to an event, from how it looks now and the newest time of the last sync. */
export const kindOf = (
  item: typeof SyncedEvent.Type,
  since: string
): EventChange["kind"] => {
  if (item.status === "cancelled") {
    return "cancelled";
  }
  if (
    item.created !== undefined &&
    Date.parse(item.created) > Date.parse(since)
  ) {
    return "created";
  }
  return "changed";
};

/**
 * The change's id: the account, the calendar's label, the event and Google's own time of its last
 * change (`updated`), which only grows, marked for a cancellation, so an event cancelled, restored
 * and cancelled again is cancelled twice. A cancellation Google reports with only the id and the
 * status keeps a fixed marker. Never the sync token or the kind, which depend on what the cursor
 * already covered. Undefined when Google gave no time for a change that is not a cancellation.
 */
export const eventIdOf = (
  item: typeof SyncedEvent.Type,
  account: string,
  label: string
) => {
  const at = `${account}/${label}/${item.id}`;
  if (item.status === "cancelled") {
    return item.updated === undefined
      ? `${at}/cancelled`
      : `${at}/cancelled/${item.updated}`;
  }
  return item.updated === undefined ? undefined : `${at}/${item.updated}`;
};

/** The changes a sync page reports, and the events it gave no time for (said, not raised). */
const changesIn = (
  items: readonly (typeof SyncedEvent.Type)[],
  at: {
    readonly account: string;
    readonly label: string;
    readonly since: string;
  }
) => {
  const unreadable: string[] = [];
  const found: EventChange[] = [];
  for (const item of items) {
    const eventId = eventIdOf(item, at.account, at.label);
    if (eventId === undefined) {
      unreadable.push(item.id);
      continue;
    }
    const change: EventChange = {
      account: at.account,
      at: item.updated ?? at.since,
      calendar: at.label,
      calendar_event_id: item.id,
      event_id: eventId,
      kind: kindOf(item, at.since),
    };
    found.push(
      item.recurringEventId === undefined
        ? change
        : { ...change, recurring_event_id: item.recurringEventId }
    );
  }
  return { found, unreadable };
};

/** Why a stored cursor was not used, when there was one. */
const restartReason = (
  decoded: Cursor | undefined,
  account: string
): RestartReason => {
  if (decoded === undefined) {
    return "token_dropped";
  }
  return decoded.account === account ? "settings_changed" : "account_changed";
};

/** One poll: one page of Calendar's sync for the account and the calendar labelled `label`. */
export const pollEvents = (stored: string | undefined, label: string) =>
  Effect.gen(function* syncCalendar() {
    const log = yield* EvlogLogger;
    const { watchAccount, watchCalendars } = yield* settings.get;
    const watched = watchCalendars.find((one) => one.label === label);
    if (watched === undefined) {
      return yield* new PollFailed({
        reason: `watchCalendars has no calendar labelled ${label}`,
      });
    }
    const watchCalendar = watched.calendar;
    const found = yield* service
      .find(watchAccount === "" ? undefined : watchAccount)
      .pipe(Effect.mapError(refusedPoll));
    const { account } = found;
    const owner = ownerOf(found);
    const decoded =
      stored === undefined
        ? undefined
        : yield* Schema.decodeEffect(Cursor)(stored).pipe(
            Effect.orElseSucceed(constUndefined)
          );
    // Another account's or calendar's token says nothing about this one: start from now.
    const usable =
      decoded?.account === account && decoded.calendar === watchCalendar;
    const at: Cursor = usable
      ? decoded
      : {
          account,
          calendar: watchCalendar,
          phase: "reading",
          // Google's time, from the first page's answer: never this worker's clock.
          since: "",
        };
    const restarted =
      stored === undefined || usable
        ? undefined
        : restartReason(decoded, account);
    const asked = yield* service
      .send({
        account,
        insteadOfTools: { reason: "watch" },
        method: "GET",
        ...eventsAt(watchCalendar),
        query:
          at.phase === "following"
            ? { ...ASKED, pageToken: at.page, syncToken: at.token }
            : { ...ASKED, pageToken: at.page },
      })
      .pipe(
        service.as(SyncPage),
        Effect.map((page) => ({ gone: false as const, page })),
        // Google dropped the token: read everything again for a new one.
        Effect.catchTag("ServiceRefused", (error) =>
          error.status === GONE
            ? Effect.succeed({ gone: true as const, page: undefined })
            : Effect.fail(error)
        ),
        Effect.mapError(refusedPoll)
      );
    if (asked.gone) {
      log.set({ calendar_watch: { account, token_dropped: true } });
      const restart: Cursor = {
        account,
        calendar: watchCalendar,
        phase: "reading",
        since: at.since,
      };
      return {
        changes: [],
        cursor: yield* Schema.encodeEffect(Cursor)(restart).pipe(Effect.orDie),
        more: true,
        owner,
        restarted: "token_dropped" as const,
      };
    }
    const { page } = asked;
    const items = page.items ?? [];
    // Reading every event only finds the token; following one reports what changed.
    const { found: changed, unreadable } =
      at.phase === "following"
        ? changesIn(items, { account, label, since: at.since })
        : { found: [], unreadable: [] };
    // Oldest first by Google's `updated`, as changes() hands them on.
    changed.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const base = {
      account,
      calendar: watchCalendar,
      phase: page.nextSyncToken === undefined ? at.phase : "following",
      since: newest(items, at.since === "" ? (page.updated ?? "") : at.since),
    } satisfies Cursor;
    // A new token once the last page is read; the one being followed until then.
    const token = page.nextSyncToken ?? at.token;
    const withToken = token === undefined ? base : { ...base, token };
    const next =
      page.nextPageToken === undefined
        ? withToken
        : { ...withToken, page: page.nextPageToken };
    log.set({
      calendar_watch: {
        account,
        changed: changed.map(
          ({ calendar_event_id, kind }) => `${calendar_event_id}:${kind}`
        ),
        phase: at.phase,
      },
    });
    return {
      changes: changed,
      cursor: yield* Schema.encodeEffect(Cursor)(next).pipe(Effect.orDie),
      more: page.nextPageToken !== undefined,
      owner,
      restarted,
      unreadable,
    };
  });

/** The event and the poll behind it. */
export const eventWatch = changes({
  // One record and lock per watched calendar, by the person's label for it.
  keys: settings.get.pipe(
    Effect.map(({ watchCalendars }) => watchCalendars.map(({ label }) => label))
  ),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  event: eventChanged,
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  poll: pollEvents,
});

/** The watch's records of an account go when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [eventWatch.kept, eventWatching.kept],
  service: service.service,
});
