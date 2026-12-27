/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Tickets that arrive or change, as the event `zendesk::on-ticket-changed`. Zendesk's webhooks need
// an address Zendesk can reach, so the worker asks instead, while something observes: one request a
// look while an account is quiet. changed-tickets.ts says how the list is read.
import { createHash } from "node:crypto";

import { Effect, Layer, Schedule, Schema, Stream } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, PollFailed, refusedPoll } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { changedSince, Place, startNow } from "./changed-tickets.ts";
import type { Changed } from "./changed-tickets.ts";
import { onAccountRemoved, ticketChanged } from "./event-contracts.ts";
import type { TicketChanged } from "./event-contracts.ts";
import { isOn, setObservable, SWITCHED_OFF, turned } from "./event-switch.ts";
import { PAGE } from "./listed-tickets.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    place: Place,
    // Whose it is, as a hash of the subdomain and Zendesk's id of the person: a name given to
    // somebody else's account starts afresh.
    whose: Schema.String,
  })
);
const encode = (cursor: typeof Cursor.Type) =>
  Schema.encodeEffect(Cursor)(cursor).pipe(Effect.orDie);

const whoseOf = (site: string | undefined, user: string) =>
  createHash("sha256")
    .update(`${site ?? ""}/${user}`)
    .digest("hex")
    .slice(0, 16);

const eventOf =
  (account: string) =>
  ({ at, id, kind, status }: Changed): TicketChanged => ({
    account,
    at,
    event_id: `${account}/${id}/${at}`,
    kind,
    status,
    ticket_id: id,
  });

const pollTickets = (stored: string | undefined, account: string) =>
  Effect.gen(function* lookFromCursor() {
    // Also for the accounts left of a check during which it was switched off.
    if (!(yield* isOn)) {
      return yield* new PollFailed({ reason: SWITCHED_OFF.message });
    }
    const connected = yield* service.find(account);
    const whose = whoseOf(connected.site, connected.identity.id);
    const owner = ownerOf(connected);
    const at =
      stored === undefined
        ? undefined
        : yield* Schema.decodeEffect(Cursor)(stored).pipe(
            Effect.orElseSucceed(constUndefined)
          );
    if (at === undefined || at.whose !== whose) {
      const place = yield* startNow(account);
      if (place === undefined) {
        return yield* new PollFailed({
          reason: "Zendesk listed no ticket and did not say what time it is",
        });
      }
      let restarted: RestartReason | undefined;
      if (stored !== undefined) {
        restarted = at === undefined ? "token_dropped" : "account_changed";
      }
      return {
        changes: [],
        cursor: yield* encode({ place, whose }),
        owner,
        restarted,
      } satisfies Poll<TicketChanged>;
    }
    const look = yield* changedSince(account, at.place);
    (yield* EvlogLogger).set({
      zendesk: { account, changed: look.changed.length },
    });
    return {
      changes: look.changed.map(eventOf(account)),
      cursor: yield* encode({ place: look.place, whose }),
      more: look.more,
      owner,
      said: look.said,
      unreadable: look.unreadable,
    } satisfies Poll<TicketChanged>;
  }).pipe(
    // By account: a look goes through several, and they share its event.
    Effect.tapError(({ _tag }) =>
      Effect.gen(function* nameFailure() {
        (yield* EvlogLogger).set({ zendesk: { failed: { [account]: _tag } } });
      })
    ),
    Effect.mapError((failure) =>
      failure._tag === "PollFailed" ? failure : refusedPoll(failure)
    )
  );

// None while the event is off. Else every connected account with Zendesk on, unless the person named
// some.
const watched = settings.get.pipe(
  Effect.flatMap(({ eventAccounts, reportTicketChanges }) =>
    reportTicketChanges
      ? service.connected.pipe(
          Effect.map((accounts) =>
            eventAccounts.length === 0
              ? accounts
              : accounts.filter((account) => eventAccounts.includes(account))
          )
        )
      : Effect.succeed([])
  )
);

export const ticketEvents = changes({
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  event: ticketChanged,
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  keys: watched,
  poll: pollTickets,
  // All a look reads, or what is over would hold the cursor.
  raisesPerLook: Effect.succeed(PAGE),
});

/** What is kept about an account, all of it in the cursor, goes when the person removes it. */
const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [ticketEvents.kept],
  service: service.service,
});

/**
 * The event as its switch stands. It is served once the stored settings have been read: until then
 * they are the defaults, and whoever observed it before a restart would be turned away for good.
 * Meanwhile an observer waits, since nobody serves what it observes.
 */
const switched = Layer.unwrap(
  Effect.gen(function* serveAsSwitched() {
    yield* settings.loaded.pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: (isLoaded) => isLoaded,
      })
    );
    const startsOn = yield* isOn;
    yield* setObservable(startsOn);
    // What the event keeps outlives a restart that finds it on: only a turn of the switch clears it.
    const turns = Stream.concat(
      Stream.succeed(startsOn),
      settings.changes.pipe(
        Stream.map(({ reportTicketChanges }) => reportTicketChanges)
      )
    ).pipe(Stream.changes);
    yield* (startsOn ? Stream.drop(turns, 1) : turns).pipe(
      Stream.switchMap((on) => Stream.fromEffect(turned(on))),
      Stream.runDrain,
      Effect.forkScoped
    );
    return ticketEvents.layer;
  })
);

/** The event, its poll and what clears up behind it. */
export const events = Layer.mergeAll(switched, forgetting);
