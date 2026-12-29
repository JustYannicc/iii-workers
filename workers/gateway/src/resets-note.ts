// What gateway::resets::use-when-empty goes by, in a file of the gateway's own: whether the person allows
// it, and when it last sent a reset for an account. iii's state and settings hold neither, since others can
// write there: a permission somebody else wrote, or a list of uses that was deleted or put back, must not
// spend a reset. By the vendor's account, so one behind two proxies counts once.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Context, Effect, Option, Schema, Semaphore } from "effect";

import { HistoryFile } from "./environment.ts";

const Note = Schema.Struct({
  /** Only gateway::resets::allow writes it, which only the gateway's page can call. */
  allowed: Schema.Boolean,
  /** By account, in milliseconds. */
  days: Schema.Record(Schema.String, Schema.Int),
});
export type ResetNote = typeof Note.Type;
const decodeNote = Schema.decodeUnknownEffect(Schema.fromJsonString(Note));
const NONE: ResetNote = { allowed: false, days: {} };
const isMissing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

export interface NoteFile {
  /** Fails on a file that cannot be read as such. */
  readonly read: Effect.Effect<ResetNote, "no_record">;
  readonly write: (note: ResetNote) => Effect.Effect<void, "no_record">;
}

const failed = () => "no_record" as const;

export const noteFile = (file: string): NoteFile => ({
  read: Effect.tryPromise({
    // No file yet is no permission and no use; any other failure stops the function.
    catch: (error) =>
      isMissing(error) ? ("missing" as const) : ("no_record" as const),
    try: async () => await readFile(file, "utf-8"),
  }).pipe(
    Effect.flatMap((text) => decodeNote(text).pipe(Effect.mapError(failed))),
    Effect.catchIf(
      (reason) => reason === "missing",
      () => Effect.succeed(NONE)
    ),
    Effect.mapError(failed)
  ),
  write: (note) =>
    Effect.tryPromise({
      catch: failed,
      try: async () => {
        await mkdir(path.dirname(file), { mode: 0o700, recursive: true });
        // Whole or not at all: a cut in between leaves the old one, and no other writer shares the part.
        const part = `${file}.${randomUUID()}.part`;
        try {
          await writeFile(part, JSON.stringify(note), {
            flush: true,
            mode: 0o600,
          });
          await rename(part, file);
        } finally {
          await rm(part, { force: true });
        }
      },
    }),
});

/** In place of the file beside the usage history, for tests. */
export const ResetNotes = Context.Reference<Option.Option<NoteFile>>(
  "gateway/ResetNotes",
  { defaultValue: () => Option.none() }
);

/** The gateway's own, in GATEWAY_DATA_DIR. */
const ownNote = Effect.gen(function* openNote() {
  const given = yield* ResetNotes;
  const beside = path.dirname(yield* HistoryFile);
  return Option.getOrElse(given, () =>
    noteFile(path.join(beside, "resets-when-empty.json"))
  );
});

export const readNote = ownNote.pipe(Effect.flatMap(({ read }) => read));

// A switch turned off while a use is noted must not be written over.
const changes = Semaphore.makeUnsafe(1);

/** Changes the note as it is now; false when `change` wants nothing. */
export const changeNote = (
  change: (note: ResetNote) => ResetNote | undefined
) =>
  Effect.gen(function* changeOwn() {
    const { read, write } = yield* ownNote;
    const next = change(yield* read);
    if (next === undefined) {
      return false;
    }
    yield* write(next);
    return true;
  }).pipe(Semaphore.withPermits(changes, 1));
