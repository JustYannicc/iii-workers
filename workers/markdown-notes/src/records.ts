// The vault's history, its waiting conflicts and its devices: what Obsidian's file recovery, version
// history and sync status show a person, as functions. Resolving a conflict is a write.
import { Effect } from "effect";
import { callerName, EvlogLogger, implement } from "iii-effect";

import { conflictsOf, resolveConflict } from "./conflicts.ts";
import { agent, current, deviceAuthor, vaultIo } from "./context.ts";
import {
  changes,
  conflicts,
  devices,
  history,
  resolve,
  RevisionNotFound,
} from "./contracts.ts";
import {
  announce,
  announcingLanded,
  deviceName,
  deviceOf,
  devicesOf,
} from "./devices.ts";
import { gitText } from "./git.ts";
import { changesOf, historyOf } from "./history.ts";
import { finishing } from "./keeping.ts";
import { exclusively } from "./repository.ts";
import { notePath } from "./vault.ts";

export const historyLive = implement(
  history,
  ({ before, limit = 50, path: given }) =>
    Effect.gen(function* historyHandler() {
      const log = yield* EvlogLogger;
      const { dir } = yield* current;
      const path = given === undefined ? undefined : yield* notePath(given);
      const page = yield* vaultIo(
        historyOf(dir, {
          limit: limit + 1,
          ...(before === undefined ? {} : { before }),
          ...(path === undefined ? {} : { path }),
        })
      );
      const entries = page.slice(0, limit);
      log.set({ notes: { entries: entries.length, path } });
      return { entries, more: page.length > limit };
    })
);

/** A revision that exists, or RevisionNotFound. */
const commitOf = (dir: string, revision: string) =>
  vaultIo(gitText(dir, ["cat-file", "-t", revision], { accept: [128] })).pipe(
    Effect.flatMap((kind) =>
      kind === "commit"
        ? Effect.succeed(revision)
        : Effect.fail(new RevisionNotFound({ revision }))
    )
  );

/** Whether a path was added, changed or deleted, from its blob after and its blob before. */
const kindOf = (after: string | null, before: string) => {
  if (after === null) {
    return "deleted";
  }
  return before === "" ? "added" : "changed";
};

export const changesLive = implement(changes, ({ from, to }) =>
  Effect.gen(function* changesHandler() {
    const log = yield* EvlogLogger;
    const { dir, head } = yield* current;
    const end = to === undefined ? head : yield* commitOf(dir, to);
    if (end === undefined) {
      return { changes: [] };
    }
    const start = from === undefined ? undefined : yield* commitOf(dir, from);
    const listed = yield* vaultIo(changesOf(dir, start, end));
    const described: {
      change: "added" | "changed" | "deleted";
      path: string;
    }[] = [];
    for (const entry of listed) {
      const before =
        start === undefined
          ? ""
          : yield* vaultIo(
              gitText(
                dir,
                ["rev-parse", "--verify", "-q", `${start}:${entry.path}`],
                {
                  accept: [1, 128],
                }
              )
            );
      described.push({ change: kindOf(entry.blob, before), path: entry.path });
    }
    log.set({ notes: { changes: described.length } });
    return { changes: described };
  })
);

export const conflictsLive = implement(conflicts, () =>
  Effect.gen(function* conflictsHandler() {
    const log = yield* EvlogLogger;
    const { dir } = yield* current;
    const waiting = yield* vaultIo(conflictsOf(dir));
    log.set({ notes: { conflicts: waiting.length } });
    return {
      conflicts: waiting.map(({ author, conflict, missing, paths, time }) => ({
        author,
        conflict,
        missing,
        paths,
        time,
      })),
    };
  })
);

export const resolveLive = implement(resolve, ({ choices, conflict }) =>
  Effect.gen(function* resolveHandler() {
    const log = yield* EvlogLogger;
    const { dir, values } = yield* current;
    log.set({
      notes: {
        conflict,
        effect: "write",
        write: "markdown-notes::conflicts::resolve",
      },
    });
    // Chosen in Obsidian, it is that device's in the history; anything else is an agent's.
    const device = deviceOf(yield* callerName);
    const author =
      device === undefined
        ? agent(values.agentName)
        : deviceAuthor(device, yield* deviceName(dir, device));
    const resolved = yield* vaultIo(
      exclusively(
        resolveConflict(
          dir,
          conflict,
          choices,
          author,
          device === undefined ? finishing(dir, values) : undefined
        )
      )
    ).pipe((landed) => announcingLanded(landed, dir));
    yield* announce(dir, resolved.commit);
    log.set({
      notes: { commit: resolved.commit, paths: resolved.paths.length },
    });
    return resolved;
  })
);

export const devicesLive = implement(devices, () =>
  Effect.gen(function* devicesHandler() {
    const log = yield* EvlogLogger;
    const { dir } = yield* current;
    const known = yield* devicesOf(dir);
    log.set({ notes: { devices: known.length } });
    return { devices: known };
  })
);

export const records = [
  historyLive,
  changesLive,
  conflictsLive,
  resolveLive,
  devicesLive,
] as const;
