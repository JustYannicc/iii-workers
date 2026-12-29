// gateway::resets::use-when-empty: uses one saved Claude reset where the rule (resets-rule.ts) says there
// is need. A caller only says that it is time to look, so it matters little who that is.
import { randomUUID } from "node:crypto";

import { Clock, Context, Effect, Semaphore } from "effect";
import { failureKind, implement } from "iii-effect";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

import { labelOf } from "./accounts.ts";
import { present } from "./fields.ts";
import { open } from "./handlers.ts";
import type { Connection } from "./management.ts";
import { ResetFiles } from "./resets-ask.ts";
import type { ResetFile } from "./resets-ask.ts";
import {
  ResetRefused,
  resetsUsed,
  resetUseWhenEmpty,
} from "./resets-contract.ts";
import { heldUntil, pressesOf } from "./resets-record.ts";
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
// Two looks at once would each choose one.
const looks = Semaphore.makeUnsafe(1);

const refused = (reason: "busy" | "no_record") => new ResetRefused({ reason });

const MAY_BE_USED = new Set(["already_used", "no_answer", "reset"]);

const isToday = (use: SavedUse, now: number) => now - use.at < DAY_MS;

/** An account as Claude describes it now; none for one nobody can use until its person acts. */
const askOne = (
  connection: Connection,
  file: ResetFile,
  uses: readonly SavedUse[],
  now: number
) =>
  Effect.gen(function* askClaude() {
    const reading = yield* readResets(connection, file, "claude", now);
    const account = accountOf("claude", reading);
    const last = yield* pressesOf(account);
    const spent =
      heldUntil(last, now) !== undefined ||
      stillOpen(last, reading, now).length > 0 ||
      uses.some(
        (use) =>
          isToday(use, now) &&
          (use.account === account || use.index === file.auth_index)
      );
    return [
      {
        grants: reading.grants,
        ready: { account, file, last, provider: "claude" as const, reading },
        spent,
        windows: reading.windows,
      },
    ];
  }).pipe(
    // One that was not read counts as having room, and nothing is used for it.
    Effect.matchEager({
      onFailure: (reason) =>
        reason === "signed_out" || reason === "turned_off"
          ? []
          : [{ grants: [], spent: true, windows: undefined }],
      onSuccess: (read) => read,
    })
  );

type Ready = Effect.Success<ReturnType<typeof askOne>>[number] & Asked;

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
    // Written before anything is sent, and only when no other gateway was faster.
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
      // Refused before anything was sent: the day's one is still there.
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
    const { uses } = yield* usesOf(connection);
    const untold = uses.filter(({ told }) => !told);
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
      yield* changeUses(connection, (now) =>
        now.map((one) => (one.id === use.id ? { ...one, told: true } : one))
      );
    }
  }).pipe(
    // The use stands whatever becomes of its notice; the next look tries again.
    Effect.catchCause((cause) =>
      Effect.logWarning("a used reset was not told of", failureKind(cause))
    )
  );

export const resetsUsedLive = implement(resetsUsed, ({ instance: name }) =>
  Effect.gen(function* listUses() {
    const { connection } = yield* open(name);
    const { uses } = yield* usesOf(connection).pipe(Effect.mapError(refused));
    return {
      instance: connection.instance.name,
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
      const now = yield* Clock.currentTimeMillis;
      const looked = yield* ResetLooks;
      const { uses } = yield* usesOf(connection).pipe(Effect.mapError(refused));
      if (now - (looked.get(connection.instance.url) ?? -Infinity) < LOOK_MS) {
        const latest = uses.findLast((use) => now - use.at < LOOK_MS);
        return {
          ...say("looked_just_now" as const),
          ...present({
            lately: latest && sentOf(connection, latest),
          }),
        };
      }
      looked.set(connection.instance.url, now);
      yield* tell(connection);
      const { body } = yield* connection.read("auth-files", ResetFiles);
      const asked: readonly Ready[] = (yield* Effect.forEach(
        body.files.filter((file) => providerOf(file) === "claude"),
        (file) => askOne(connection, file, uses, now)
      )).flat();
      const chosen = resetToUse(asked, now);
      if ("nothing" in chosen) {
        return say(chosen.nothing);
      }
      const { account, grant } = chosen;
      if (!("ready" in account)) {
        return say("no_reset" as const);
      }
      const used = yield* useOne(connection, account, grant);
      yield* tell(connection);
      log.set({ gateway: { resetWhenEmpty: { used } } });
      return { instance, used };
    }).pipe(Semaphore.withPermits(looks, 1))
);
