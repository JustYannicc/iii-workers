// gateway::resets::use-when-empty: uses one saved Claude reset where the rule (resets-rule.ts) says there
// is need. A caller only says that it is time to look, so it matters little who that is.
import { randomUUID } from "node:crypto";

import { Clock, Context, Effect, Semaphore } from "effect";
import { EvlogLogger, failureKind, implement } from "iii-effect";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

import { labelOf, readAccounts, toAccount } from "./accounts.ts";
import { needsPerson } from "./capacity-quota.ts";
import { present } from "./fields.ts";
import { open } from "./handlers.ts";
import type { Connection } from "./management.ts";
import { asking, ResetFiles } from "./resets-ask.ts";
import type { ResetFile } from "./resets-ask.ts";
import { claude } from "./resets-claude.ts";
import {
  ResetRefused,
  resetsAllow,
  resetsUsed,
  resetUseWhenEmpty,
} from "./resets-contract.ts";
import { changeDays, resetNotes } from "./resets-note.ts";
import { heldUntil, HOLD_MS, pressesOf } from "./resets-record.ts";
import { DAY_MS, resetToUse } from "./resets-rule.ts";
import type { Asked } from "./resets-rule.ts";
import { changeUses, usesOf } from "./resets-used.ts";
import type { SavedUse } from "./resets-used.ts";
import {
  accountOf,
  providerOf,
  readResets,
  stillOpen,
  useReady,
} from "./resets.ts";

/** Claude is not asked more often, however often this is called. */
const LOOK_MS = 5 * 60_000;
/** By proxy, when it last did. After a restart the first look waits for nothing. */
export const ResetLooks = Context.Reference<Map<string, number>>(
  "gateway/ResetLooks",
  { defaultValue: () => new Map() }
);
/** The uses under way, from before the switch is read for the last time until Claude answered. */
const sending = new Set<symbol>();
// Two looks at once would each choose one.
const looks = Semaphore.makeUnsafe(1);

const refused = (reason: "busy" | "no_record") => new ResetRefused({ reason });

/** The person's switch on the Models page. */
const isAllowed = Effect.gen(function* readSwitch() {
  const { allowed } = yield* resetNotes;
  return yield* allowed.read.pipe(Effect.mapError(refused));
});

const MAY_BE_USED = new Set(["already_used", "no_answer", "reset"]);

const isToday = (use: SavedUse, now: number) => now - use.at < DAY_MS;

/** What is known before Claude is asked: the day's uses, and whom only its person can bring back. */
interface Known {
  readonly days: Readonly<Record<string, number>>;
  readonly now: number;
  readonly out: ReadonlySet<string>;
  readonly uses: readonly SavedUse[];
}

/** How far the clocks of two gateways may be apart. */
const CLOCKS_APART_MS = 60_000;

/** An account of which nothing is known counts as having room, and nothing is used for it. */
const UNREAD: Asked = {
  busy: false,
  grants: [],
  spent: true,
  windows: undefined,
};

/** An account whose limits Claude states without a word on resets: used up or not, it has none. */
const withoutResets = (connection: Connection, file: ResetFile) =>
  claude.limits(asking(connection, file, claude)).pipe(
    Effect.map((windows): Asked => ({ ...UNREAD, windows })),
    Effect.orElseSucceed(() => UNREAD)
  );

/** An account as Claude describes it now; none for one nobody can use until its person acts. */
const askOne = (
  connection: Connection,
  file: ResetFile,
  { days, now, out, uses }: Known
) =>
  Effect.gen(function* askClaude() {
    const reading = yield* readResets(connection, file, "claude", now);
    const account = accountOf("claude", reading);
    const last = yield* pressesOf(account);
    const held = heldUntil(last, now) !== undefined;
    // A send that lies ahead is a wrong clock's: it holds its own account, not every other one for long.
    const busy = held && (last?.sentAt ?? 0) <= now + CLOCKS_APART_MS;
    const spent =
      held ||
      stillOpen(last, reading, now).length > 0 ||
      now - (days[account] ?? -Infinity) < DAY_MS ||
      uses.some(
        (use) =>
          isToday(use, now) &&
          (use.account === account || use.index === file.auth_index)
      );
    return [
      {
        busy,
        grants: reading.grants,
        ready: { account, file, last, provider: "claude" as const, reading },
        spent,
        windows: reading.windows,
      },
    ];
  }).pipe(
    Effect.catchIf(
      (reason) => reason === "not_in_answer",
      () => withoutResets(connection, file).pipe(Effect.map((one) => [one]))
    ),
    // Refused by Claude alone may be a token about to be renewed. The proxy knows who is signed out.
    Effect.matchEager({
      onFailure: (reason) =>
        reason === "turned_off" || out.has(file.auth_index) ? [] : [UNREAD],
      onSuccess: (read) => read,
    })
  );

type Ready = Asked & Effect.Success<ReturnType<typeof askOne>>[number];

/** Every account Claude answered for, with how many presses it has had. */
const pressesIn = (asked: readonly Ready[]) =>
  new Map(
    asked.flatMap((one) =>
      "ready" in one
        ? [[one.ready.account, one.ready.last?.turn ?? 0] as const]
        : []
    )
  );

/**
 * Whether any of them was pressed since `before`, by a person or another gateway: that account may have
 * room by now, whatever Claude said of it a moment ago.
 */
const wasPressed = (
  before: ReadonlyMap<string, number>,
  now: ReadonlyMap<string, number>
) => [...now].some(([account, turn]) => before.get(account) !== turn);

/** A use as it is told. One that used nothing took none away. */
const sentOf = (
  connection: Connection,
  { at, index, left, outcome = "no_answer" }: SavedUse
) => ({
  at: new Date(at).toISOString(),
  label: labelOf(connection.instance, {
    auth_index: index,
    provider: "claude",
  }),
  left: MAY_BE_USED.has(outcome) ? left : left + 1,
  outcome,
});

/** Writes the use down, sends it once and keeps what came of it. */
const useOne = (
  connection: Connection,
  { ready }: Extract<Ready, { ready: unknown }>,
  grant: Asked["grants"][number]
) =>
  Effect.gen(function* useReset() {
    const at = yield* Clock.currentTimeMillis;
    const { account, file } = ready;
    const listed = ready.reading.grants.reduce((sum, one) => sum + one.left, 0);
    const use: SavedUse = {
      account,
      at,
      id: randomUUID(),
      index: file.auth_index,
      left: Math.max(0, listed - 1),
      told: false,
    };
    // Written before anything is sent, first where only this gateway writes, then where another one sees it.
    const isFree = yield* changeDays((days) =>
      at - (days[account] ?? -Infinity) >= DAY_MS
        ? { ...days, [account]: at }
        : undefined
    ).pipe(Effect.mapError(refused));
    if (!isFree) {
      return yield* refused("busy");
    }
    const isMine = yield* changeUses(connection, (uses) =>
      uses.some((other) => other.account === account && isToday(other, at))
        ? undefined
        : [...uses, use]
    ).pipe(Effect.mapError(refused));
    if (!isMine) {
      return yield* refused("busy");
    }
    const keep = (outcome: SavedUse["outcome"]) =>
      changeUses(connection, (uses) =>
        uses.flatMap((one) => {
          if (one.id !== use.id) {
            return [one];
          }
          return outcome === undefined ? [] : [{ ...one, outcome }];
        })
      ).pipe(
        // Unwritten it stays without an answer, and the day's one is used up all the same.
        Effect.catch(() => Effect.logWarning("a used reset was not settled"))
      );
    const { outcome } = yield* useReady(connection, { ...ready, grant }).pipe(
      // Refused before anything was sent. The day's one counts as used all the same.
      Effect.tapErrorTag("ResetRefused", () => keep(undefined))
    );
    yield* keep(outcome);
    return sentOf(connection, { ...use, outcome });
  });

const wordsOf = ({ left, outcome }: ReturnType<typeof sentOf>) => {
  const still = left === 1 ? "1 is left" : `${left} are left`;
  if (outcome === "reset") {
    return {
      body: `An account whose week was used up has room again; ${still}. In iii: Models.`,
      title: "Claude: a saved limit reset was used",
    };
  }
  return MAY_BE_USED.has(outcome)
    ? {
        body: `Claude did not confirm it, and it is not sent again by itself. If it was used, ${still}. In iii: Models.`,
        title: "Claude: a saved limit reset may have been used",
      }
    : {
        body: `Claude did not take it; ${still}. In iii: Models.`,
        title: "Claude: a saved limit reset was refused",
      };
};

/** One notice for each use, also for one that a restart or a queue in trouble kept back. */
const tell = (connection: Connection) =>
  Effect.gen(function* tellUses() {
    const uses = (yield* usesOf(connection)) ?? [];
    const now = yield* Clock.currentTimeMillis;
    // One without an answer may still be on its way in another gateway.
    const untold = uses.filter(
      ({ at, outcome, told }) =>
        !told && (outcome !== undefined || now - at >= HOLD_MS)
    );
    if (untold.length === 0 || !(yield* deviceTakesNotices)) {
      return;
    }
    for (const use of untold) {
      const sent = sentOf(connection, use);
      const isTaken = yield* noticeToDevice({
        ...wordsOf(sent),
        deliveryId: `reset-${use.id}`,
        details: sent.label,
        urgency: "normal",
      });
      if (!isTaken) {
        return;
      }
      yield* changeUses(connection, (kept) =>
        kept.map((one) => (one.id === use.id ? { ...one, told: true } : one))
      );
    }
  }).pipe(
    // The use stands whatever becomes of its notice; the next look tries again.
    Effect.catchCause((cause) =>
      Effect.logWarning("a used reset was not told of", failureKind(cause))
    )
  );

/** The page's switch: `callers: "app"` lets only a page of the console through, where a person presses it. */
export const resetsAllowLive = implement(resetsAllow, ({ on }) =>
  Effect.gen(function* allow() {
    const { allowed } = yield* resetNotes;
    yield* allowed.write(on).pipe(Effect.mapError(refused));
    (yield* EvlogLogger).set({ gateway: { resetWhenEmpty: { allowed: on } } });
    // Read after the write: a use that began before it says so here, and one after it finds it off.
    return { on, ...(!on && sending.size > 0 && { underway: true as const }) };
  })
);

export const resetsUsedLive = implement(resetsUsed, ({ instance: name }) =>
  Effect.gen(function* listUses() {
    const { connection } = yield* open(name);
    const uses =
      (yield* usesOf(connection).pipe(Effect.mapError(refused))) ?? [];
    return {
      instance: connection.instance.name,
      on: yield* isAllowed,
      uses: uses.toReversed().map((use) => sentOf(connection, use)),
    };
  })
);

export const resetUseWhenEmptyLive = implement(
  resetUseWhenEmpty,
  ({ instance: name }) =>
    Effect.gen(function* useWhenEmpty() {
      const { connection, log } = yield* open(name);
      const instance = connection.instance.name;
      const say = <Why extends string>(nothing: Why) => {
        log.set({ gateway: { resetWhenEmpty: { nothing } } });
        return { instance, nothing };
      };
      if (!(yield* isAllowed)) {
        return say("switched_off" as const);
      }
      const days = yield* (yield* resetNotes).days.read.pipe(
        Effect.mapError(refused)
      );
      const now = yield* Clock.currentTimeMillis;
      const looked = yield* ResetLooks;
      const uses =
        (yield* usesOf(connection).pipe(Effect.mapError(refused))) ?? [];
      if (now - (looked.get(connection.instance.url) ?? -Infinity) < LOOK_MS) {
        const latest = uses.findLast((use) => now - use.at < LOOK_MS);
        return {
          ...say("looked_just_now" as const),
          ...present({
            lately: latest && sentOf(connection, latest),
          }),
        };
      }
      const { entries } = yield* readAccounts(connection, false);
      const out = new Set(
        entries.flatMap((entry) =>
          needsPerson(toAccount(connection.instance, entry))
            ? [entry.auth_index]
            : []
        )
      );
      const { body } = yield* connection.read("auth-files", ResetFiles);
      looked.set(connection.instance.url, now);
      yield* tell(connection);
      const look = Effect.gen(function* lookAtAll() {
        const at = yield* Clock.currentTimeMillis;
        const asked: readonly Ready[] = (yield* Effect.forEach(
          body.files.filter((file) => providerOf(file) === "claude"),
          (file) => askOne(connection, file, { days, now: at, out, uses })
        )).flat();
        return { chosen: resetToUse(asked, at), presses: pressesIn(asked) };
      });
      const first = yield* look;
      if ("nothing" in first.chosen) {
        return say(first.chosen.nothing);
      }
      // Reading every account takes a while, and a person may press in it. So all are read again before
      // one is used, and no account may have had a press since the first look, nor in the second one.
      const { chosen, presses } = yield* look;
      if ("nothing" in chosen) {
        return say(chosen.nothing);
      }
      // Also one that only the first look could read.
      const seen = new Map([...first.presses, ...presses]);
      const latest = new Map(
        yield* Effect.forEach(seen.keys(), (account) =>
          pressesOf(account).pipe(
            Effect.map((last) => [account, last?.turn ?? 0] as const),
            Effect.mapError(refused)
          )
        )
      );
      if (wasPressed(first.presses, presses) || wasPressed(seen, latest)) {
        return say("one_on_its_way" as const);
      }
      const { account, grant } = chosen;
      if (!("ready" in account)) {
        return say("no_reset" as const);
      }
      // Its name first, then the switch, which may have been turned off while the accounts were read.
      const thisUse = Symbol("use");
      sending.add(thisUse);
      const used = yield* Effect.gen(function* useIfAllowed() {
        return (yield* isAllowed)
          ? yield* useOne(connection, account, grant)
          : undefined;
      }).pipe(Effect.ensuring(Effect.sync(() => sending.delete(thisUse))));
      if (used === undefined) {
        return say("switched_off" as const);
      }
      yield* tell(connection);
      log.set({ gateway: { resetWhenEmpty: { used } } });
      return { instance, used };
    }).pipe(Semaphore.withPermits(looks, 1))
);
