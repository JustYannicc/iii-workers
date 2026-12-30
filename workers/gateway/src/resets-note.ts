// What gateway::resets::use-when-empty goes by, in two files of the gateway's own: whether the person allows
// it, and when it last sent a reset for an account. iii's state and settings hold neither, since others can
// write there: a permission somebody else wrote, or a list of uses that was deleted or put back, must not
// spend a reset. Two files, so that noting a use, in another gateway too, never writes a permission.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Context, Effect, Option, Schema, Semaphore } from "effect";

import { HistoryFile } from "./environment.ts";

/** By the vendor's account, in milliseconds, so one behind two proxies counts once. */
const Days = Schema.Record(Schema.String, Schema.Int);
type ResetDays = typeof Days.Type;
const isMissing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

export interface OwnFile<A> {
  /** Fails on a file that cannot be read as such. */
  readonly read: Effect.Effect<A, "no_record">;
  readonly write: (note: A) => Effect.Effect<void, "no_record">;
}

const failed = () => "no_record" as const;

/** `none` is what no file yet means; any other failure stops the function. */
const ownFile = <A>(
  file: string,
  schema: Schema.Codec<A>,
  none: A
): OwnFile<A> => ({
  read: Effect.tryPromise({
    catch: (error) =>
      isMissing(error) ? ("missing" as const) : ("no_record" as const),
    try: async () => await readFile(file, "utf-8"),
  }).pipe(
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
        Effect.mapError(failed)
      )
    ),
    Effect.catchIf(
      (reason) => reason === "missing",
      () => Effect.succeed(none)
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

export interface ResetNotes {
  /** Written by gateway::resets::allow alone, which only the gateway's page can call. */
  readonly allowed: OwnFile<boolean>;
  readonly days: OwnFile<ResetDays>;
}

export const notesIn = (directory: string): ResetNotes => ({
  allowed: ownFile(
    path.join(directory, "resets-when-empty-allowed.json"),
    Schema.Boolean,
    false
  ),
  days: ownFile(path.join(directory, "resets-when-empty.json"), Days, {}),
});

/** In place of the files beside the usage history, for tests. */
export const GivenNotes = Context.Reference<Option.Option<ResetNotes>>(
  "gateway/ResetNotes",
  { defaultValue: () => Option.none() }
);

/** The gateway's own, in GATEWAY_DATA_DIR. */
export const resetNotes = Effect.gen(function* openNotes() {
  const given = yield* GivenNotes;
  const beside = path.dirname(yield* HistoryFile);
  return Option.getOrElse(given, () => notesIn(beside));
});

const changes = Semaphore.makeUnsafe(1);

/** Notes the days as they are now; false when `change` wants nothing. */
export const changeDays = (
  change: (days: ResetDays) => ResetDays | undefined
) =>
  Effect.gen(function* changeOwn() {
    const { days } = yield* resetNotes;
    const next = change(yield* days.read);
    if (next === undefined) {
      return false;
    }
    yield* days.write(next);
    return true;
  }).pipe(Semaphore.withPermits(changes, 1));
