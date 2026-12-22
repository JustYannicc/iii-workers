import { Clock, Config, Effect, Option, Schema } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  EvlogLogger,
  implement,
} from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { stateGet, stateSet } from "iii-effect/state";
import { notify } from "notify/contracts";

import { status } from "./contracts.ts";
import { folderList, mergeSizes, totals } from "./folders.ts";
import { day, empty, RecordSchema, measure, message } from "./pressure.ts";
import type { History } from "./pressure.ts";
import { settings } from "./settings.ts";

// Project just the fields needed from the stock host worker.
export const snapshot = defineFunction({
  id: "system::snapshot",
  description: "Read host volume space from the latest system sample.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    at: Schema.Int,
    volumes: Schema.Array(
      Schema.Struct({
        mount: Schema.String,
        available: Schema.Int,
        total: Schema.Int,
      })
    ),
  }),
});

const slot = { scope: "disk-warning", key: "history" };
const decode = Schema.decodeUnknownOption(RecordSchema);
const read = (recover: boolean) =>
  Effect.gen(function* readHistory() {
    const value = yield* call(stateGet, slot);
    if (value === null) {
      return empty;
    }
    const previous = decode(value);
    if (Option.isNone(previous)) {
      if (recover) {
        const log = yield* EvlogLogger;
        log.set({ historyInvalid: true });
        return empty;
      }
      return yield* new CallFailed({
        code: "INVALID_HISTORY",
        functionId: "state::get",
        message: "Disk warning history is unreadable.",
      });
    }
    return previous.value;
  });

export const statusLive = implement(status, () =>
  read(false).pipe(Effect.map((history) => history.report))
);

const freeSpace = (at: number) =>
  call(snapshot, {}, { timeout: "5 seconds" }).pipe(
    Effect.map((sample) => {
      const root = sample.volumes.find((v) => v.mount === "/");
      return root &&
        root.total > 0 &&
        root.available >= 0 &&
        root.available <= root.total &&
        Math.abs(sample.at - at) < 120_000
        ? root.available
        : null;
    }),
    // Swallowed on purpose: null sends one failed-reading alert and marks status unreadable.
    Effect.orElseSucceed(() => null)
  );

const scan = (
  previous: History,
  at: number,
  alert: boolean,
  groups: ReturnType<typeof folderList>
) =>
  Effect.gen(function* scanFolders() {
    const { baseline } = previous;
    const missing = (groups ?? []).filter(
      (group) => !baseline.some((row) => row.group === group.group)
    );
    const retry =
      previous.scannedAt === undefined || at - previous.scannedAt >= day / 4;
    const targets = alert ? (groups ?? []) : missing.filter(() => retry);
    const cached =
      alert && !retry ? (previous.pendingSizes ?? undefined) : undefined;
    const now =
      cached ??
      (yield* totals(targets)).map((row) => ({ ...row, measuredAt: at }));
    return {
      cached,
      now,
      targets,
      scannedAt:
        targets.length > 0 && !cached ? at : (previous.scannedAt ?? at),
    };
  });

export const check = Effect.gen(function* checkDisk() {
  const previous = yield* read(true);
  const limits = yield* settings.get;
  const at = yield* Clock.currentTimeMillis;
  const free = yield* freeSpace(at);
  const { alert, level, daysLeft, samples, armed, forecastActive } = measure(
    previous,
    at,
    free,
    limits
  );
  const folders = yield* Config.String("DISK_WARNING_FOLDERS").pipe(
    Config.withDefault("[]"),
    Effect.orElseSucceed(() => "[]")
  );
  const { baseline } = previous;
  const groups = folderList(folders);
  const { cached, now, targets, scannedAt } = yield* scan(
    previous,
    at,
    alert,
    groups
  );
  const log = yield* EvlogLogger;
  log.set({
    disk: {
      level,
      alert,
      readable: free !== null,
      invalidFolders: groups === null,
      missing: targets.length - now.length,
    },
  });
  const delivered =
    alert &&
    (yield* call(
      notify,
      message(
        free,
        level === "urgent",
        daysLeft,
        baseline,
        now,
        groups?.map((folder) => folder.group) ?? null,
        cached !== undefined
      ),
      { timeout: "20 seconds" }
    ).pipe(
      Effect.match({
        onFailure: (error) => {
          log.set({ delivery: error._tag });
          return false;
        },
        onSuccess: () => {
          log.set({ delivery: "sent" });
          return true;
        },
      })
    ));
  const next: History = {
    samples,
    forecastActive,
    scannedAt,
    pendingSizes: alert && !delivered ? now : null,
    baseline: alert && !delivered ? baseline : mergeSizes(baseline, now),
    unreadable: free === null && (delivered || previous.unreadable),
    sent: free !== null && delivered ? level : armed,
    report: { checkedAt: at, free, level, deliveryFailed: alert && !delivered },
  };
  yield* call(stateSet, { ...slot, value: next });
});

export const job = schedule(
  {
    id: "disk-warning::check",
    description:
      "Check the root disk on each cron tick and report new pressure or an unreadable disk to the person.",
    cron: "17,47 * * * *",
    error: CallFailed,
  },
  () => check
);
