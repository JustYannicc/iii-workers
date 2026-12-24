// The poll behind patreon::on-membership, run by changes() every poll_minutes while something
// observes the event: read the person's memberships once (two requests when the one with tiers is
// given up), decide what changed since the cursor (changes.ts), and answer the changes in the
// order they go out, with the cursor the look will have seen once they all went out. changes()
// keeps the cursor and what is due behind it, raises each change through the engine, counts its
// tries, gives up after raise_attempts, holds the cursor while max_due are waiting, and backs off
// when Patreon refuses; this file only reads Patreon.
import { randomUUID } from "node:crypto";

import { Effect, Schema, Clock } from "effect";
import { call, EvlogLogger } from "iii-effect";
import { changes, PollFailed, pollId } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import { stateGet } from "iii-effect/state";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { CursorJson, diff } from "./changes.ts";
import type { Cursor } from "./changes.ts";
import { onAccountRemoved } from "./contracts.ts";
import { onMembership } from "./events.ts";
import type { MembershipEvent } from "./events.ts";
import { readIdentity } from "./identity.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const resetId = `${pollId(onMembership.id)}::reset`;

/** Where the look before changes() kept its record; read only to say it is left over. */
const OLD_SCOPE = "patreon";
const oldKey = (account: string) => `followed/${account}`;

const readCursor = Schema.decodeUnknownOption(CursorJson);

/** A failure of the look as changes() takes it: it backs off, and the cursor stays. */
const refused = (failure: {
  readonly _tag: string;
  readonly message: string;
}) => new PollFailed({ reason: `${failure._tag}: ${failure.message}` });

/** On a first look, whether the look before changes() left its record for this account. */
const oldRecords = (account: string) =>
  call(stateGet, { key: oldKey(account), scope: OLD_SCOPE }).pipe(
    Effect.map((stored) =>
      stored === null || stored === undefined
        ? []
        : [`old_look_records: delete ${oldKey(account)} in ${OLD_SCOPE}`]
    ),
    // Only a note: a state worker that does not answer here holds no look back.
    Effect.orElseSucceed((): string[] => [])
  );

/** The account the settings name, as connect names it; connect not knowing Patreon yet fails. */
const accountNamed = Effect.gen(function* named() {
  const { account } = yield* settings.get;
  return yield* service.find(account === "" ? undefined : account).pipe(
    // connect not knowing the service yet, as at a fresh start, is a defect of its kit.
    Effect.catchDefect(() =>
      Effect.fail(
        new PollFailed({ reason: "connect does not know Patreon yet" })
      )
    )
  );
});

/** One look from `stored` (undefined on a first look): the changes since, and the next cursor. */
const lookAt = (stored: Cursor | undefined) =>
  Effect.gen(function* look() {
    const log = yield* EvlogLogger;
    const { lapse_days } = yield* settings.get;
    // The account first, so the memberships read and the cursor compared are the same account's.
    const connected = yield* accountNamed;
    const { account } = connected;
    // Another account's cursor says nothing about this one: start again from now.
    const restarted: RestartReason | undefined =
      stored === undefined || stored.account === account
        ? undefined
        : "account_changed";
    const said = stored === undefined ? yield* oldRecords(account) : [];
    const { listed, memberships, skipped } = yield* readIdentity(account);
    // An answer without the memberships relationship says nothing about them: not zero, unread.
    if (!listed) {
      return yield* new PollFailed({
        reason:
          "Patreon answered without a memberships list, which says nothing about them",
      });
    }
    const found = diff(
      restarted === undefined ? stored : undefined,
      memberships,
      {
        account,
        at: yield* Clock.currentTimeMillis,
        epoch: randomUUID().slice(0, 8),
        lapseDays: lapse_days,
        skipped,
      }
    );
    log.set({
      memberships: {
        found: found.changes.length,
        seen: memberships.length,
        skipped: skipped.length,
      },
    });
    const unknown =
      found.unknownStatus > 0 ? [`unknown_status:${found.unknownStatus}`] : [];
    const answer: Poll<MembershipEvent> = {
      changes: found.changes,
      cursor: yield* Schema.encodeEffect(CursorJson)(found.cursor).pipe(
        Effect.orDie
      ),
      owner: ownerOf(connected),
      restarted,
      said: [...said, ...unknown],
      unreadable: skipped.map((id) => `membership ${id}`),
    };
    return answer;
  }).pipe(
    Effect.mapError((failure) =>
      failure._tag === "PollFailed" ? failure : refused(failure)
    )
  );

/**
 * The poll changes() asks once a tick. A cursor it cannot read is never taken for a starting
 * point, which would raise nothing for what was due behind it: the look fails until a person
 * clears it with the poll's reset.
 */
export const pollMemberships = (cursor: string | undefined) => {
  const stored = cursor === undefined ? undefined : readCursor(cursor);
  if (stored?._tag === "None") {
    return Effect.fail(
      new PollFailed({
        reason: `the cursor cannot be read; clear it with ${resetId}, and the next look starts from now`,
      })
    );
  }
  return lookAt(stored?.value);
};

/** The event and the poll behind it. */
export const membershipEvents = changes({
  attempts: settings.get.pipe(
    Effect.map(({ raise_attempts }) => raise_attempts)
  ),
  dueLimit: settings.get.pipe(Effect.map(({ max_due }) => max_due)),
  event: onMembership,
  // Stopped (0), the clock still ticks every five minutes, looking at nothing.
  every: settings.get.pipe(
    Effect.map(
      ({ poll_minutes }) =>
        `${poll_minutes === 0 ? 5 : poll_minutes} minutes` as const
    )
  ),
  // One record, the default key; none while stopped, so the record stays as it was, what was due
  // behind a held cursor included.
  keys: settings.get.pipe(
    Effect.map(({ poll_minutes }) => (poll_minutes === 0 ? [] : [""]))
  ),
  poll: pollMemberships,
  raisesPerLook: settings.get.pipe(
    Effect.map(({ raises_per_look }) => raises_per_look)
  ),
});

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [membershipEvents.kept],
  service: service.service,
});
