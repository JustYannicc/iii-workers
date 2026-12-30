// The bin and what leaves it. Who took a note away is in the history, so the bin keeps no list of
// its own. Only what the person deleted on a device goes by itself: an agent could otherwise empty
// the vault, and some weeks later nobody would have said yes to it.
import { isDeepStrictEqual } from "node:util";

import { Effect, Layer, Schedule } from "effect";
import { EvlogLogger, implement, saidOnce } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { current, vaultIo } from "./context.ts";
import {
  bin,
  describeErase,
  describeForget,
  eraseNote,
  erasing,
  forgetting,
  forgetVersions,
  NoteChanged,
  NoteNotFound,
  versions,
} from "./contracts.ts";
import { emptyBin, eraseAgain, eraseTexts, goesAt } from "./erase.ts";
import { absorbFolder } from "./folder.ts";
import { EMPTY } from "./lineage.ts";
import type { Note } from "./lineage.ts";
import { same } from "./links.ts";
import { exclusively } from "./repository.ts";
import { settings } from "./settings.ts";
import { takingOf, weighed } from "./taking.ts";
import { notePath } from "./vault.ts";

/** Deleted notes that still have a text to bring back, the last deleted first. */
const inBin = (notes: readonly Note[], erased: ReadonlySet<string>) =>
  notes
    .flatMap((note) =>
      note.deleted === undefined || note.blob === EMPTY || erased.has(note.blob)
        ? []
        : [{ deleted: note.deleted, note }]
    )
    .toSorted((a, b) => b.deleted.time.localeCompare(a.deleted.time));

/** Whether a note is, or was last, at `path`, as the vault tells two paths apart. */
const isAt = (note: Note, path: string) => same(note.path) === same(path);

/** What the person was told of a call, and what is so. */
const isAsTold = <Told extends object>(told: Told, so: Told) =>
  isDeepStrictEqual(told, so);

export const binLive = implement(bin, () =>
  Effect.gen(function* binHandler() {
    const log = yield* EvlogLogger;
    const { dir, values } = yield* current;
    const all = yield* vaultIo(
      exclusively(
        // What was deleted in the folder by hand is in the history only once it is taken in.
        absorbFolder(dir).pipe(Effect.andThen(weighed(dir)))
      )
    );
    const listed = inBin(all.notes, all.erased).map(({ deleted, note }) => {
      const { also, check, texts } = takingOf(all, note, "take");
      return {
        also,
        by: deleted.by,
        check,
        deleted: deleted.time,
        goes: goesAt(note, values.binDays),
        name: deleted.name,
        path: note.path,
        versions: texts.size,
      };
    });
    log.set({ obsidian: { bin: listed.length } });
    return { notes: listed };
  })
);

export const eraseNoteLive = implement(eraseNote, ({ path: given, ...told }) =>
  Effect.gen(function* eraseNoteHandler() {
    yield* requirePersonApproval(eraseNote);
    const log = yield* EvlogLogger;
    const { dir } = yield* current;
    const path = yield* notePath(given);
    const done = yield* vaultIo(
      exclusively(
        Effect.gen(function* eraseFromBin() {
          yield* absorbFolder(dir);
          const all = yield* weighed(dir);
          const there = inBin(all.notes, all.erased).filter(({ note }) =>
            isAt(note, path)
          );
          if (there.length === 0) {
            return yield* new NoteNotFound({ path: given });
          }
          for (const { deleted, note } of there) {
            const { also, check, kept, texts } = takingOf(all, note, "take");
            const { by } = deleted;
            if (isAsTold(told, { also, by, check, versions: texts.size })) {
              return { erased: yield* eraseTexts(dir, texts), kept };
            }
          }
          return yield* new NoteChanged({ path: given });
        })
      )
    );
    log.set({ obsidian: { ...done, effect: "erase", path } });
    return { ...done, path };
  })
);

/** The note that is at `path` now, and what forgetting its older versions would take. */
const olderOf = (dir: string, path: string, given: string) =>
  Effect.gen(function* olderOfEffect() {
    yield* absorbFolder(dir);
    const all = yield* weighed(dir);
    const note = all.notes.find(
      (each) => each.deleted === undefined && isAt(each, path)
    );
    if (note === undefined) {
      return yield* new NoteNotFound({ path: given });
    }
    return { note, ...takingOf(all, note, "keep") };
  });

export const versionsLive = implement(versions, ({ path: given }) =>
  Effect.gen(function* versionsHandler() {
    const log = yield* EvlogLogger;
    const { dir } = yield* current;
    const path = yield* notePath(given);
    const { also, check, note, texts } = yield* vaultIo(
      exclusively(olderOf(dir, path, given))
    );
    log.set({ obsidian: { path, versions: texts.size } });
    return { also, check, path: note.path, versions: texts.size };
  })
);

export const forgetVersionsLive = implement(
  forgetVersions,
  ({ path: given, ...told }) =>
    Effect.gen(function* forgetVersionsHandler() {
      yield* requirePersonApproval(forgetVersions);
      const log = yield* EvlogLogger;
      const { dir } = yield* current;
      const path = yield* notePath(given);
      const done = yield* vaultIo(
        exclusively(
          Effect.gen(function* forgetOlder() {
            const { also, check, kept, texts } = yield* olderOf(
              dir,
              path,
              given
            );
            if (!isAsTold(told, { also, check, versions: texts.size })) {
              return yield* new NoteChanged({ path: given });
            }
            return { erased: yield* eraseTexts(dir, texts), kept };
          })
        )
      );
      log.set({ obsidian: { ...done, effect: "erase", path } });
      return { ...done, path };
    })
);

export const describeEraseLive = implementDescription(
  describeErase,
  erasing.line
);
export const describeForgetLive = implementDescription(
  describeForget,
  forgetting.line
);

/**
 * Looks at the bin once: what an erasing cut short left, or an older copy put back, goes again, then
 * what the person deleted long enough ago. A vault that is not set has no bin.
 */
export const lookAtBin = Effect.gen(function* lookAtBinEffect() {
  const { dir, values } = yield* current;
  return yield* vaultIo(
    exclusively(
      Effect.gen(function* takeWhatIsDue() {
        const again = yield* eraseAgain(dir);
        const gone = yield* emptyBin(dir, values.binDays, new Date());
        return { again, gone };
      })
    )
  );
}).pipe(
  Effect.catchTag("FolderNotSet", () => Effect.succeed({ again: 0, gone: 0 })),
  Effect.tap(({ again, gone }) =>
    again + gone === 0
      ? Effect.void
      : Effect.logInfo("the bin was emptied of what is due").pipe(
          Effect.annotateLogs({ again, gone })
        )
  )
);

/** Ends once the stored settings are read: until then no folder is set, and there is no bin to see. */
const settingsRead = settings.loaded.pipe(
  Effect.repeat({
    schedule: Schedule.spaced("1 second"),
    until: (loaded) => loaded,
  })
);

/** Looks at the bin when the worker has started and every hour. */
export const binLayer = Layer.effectDiscard(
  settingsRead.pipe(
    Effect.andThen(
      lookAtBin.pipe(
        saidOnce("look at the bin"),
        Effect.repeat(Schedule.spaced("1 hour"))
      )
    ),
    Effect.forkScoped
  )
);

export const binned = [
  binLive,
  eraseNoteLive,
  versionsLive,
  forgetVersionsLive,
  describeEraseLive,
  describeForgetLive,
] as const;
