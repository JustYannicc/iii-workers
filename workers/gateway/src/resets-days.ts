// When gateway::resets::use-when-empty last sent a reset for an account, in a file of the gateway's own.
// iii's state has the list everybody sees, but others can write there: a list that was deleted or put back
// must not make room for a second use. By the vendor's account, so one behind two proxies counts once.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Context, Effect, Option, Schema } from "effect";

import { HistoryFile } from "./environment.ts";

type Days = Readonly<Record<string, number>>;
const decodeDays = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Int))
);
const isMissing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

export interface DaysFile {
  /** By account, in milliseconds. Fails on a file that cannot be read as such. */
  readonly read: Effect.Effect<Days, "no_record">;
  readonly write: (days: Days) => Effect.Effect<void, "no_record">;
}

const failed = () => "no_record" as const;

export const daysFile = (file: string): DaysFile => ({
  read: Effect.tryPromise({
    // No file yet is no use yet; any other failure stops the function.
    catch: (error) =>
      isMissing(error) ? ("missing" as const) : ("no_record" as const),
    try: async () => await readFile(file, "utf-8"),
  }).pipe(
    Effect.catchIf(
      (reason) => reason === "missing",
      () => Effect.succeed("{}")
    ),
    Effect.flatMap(decodeDays),
    Effect.mapError(failed)
  ),
  write: (days) =>
    Effect.tryPromise({
      catch: failed,
      try: async () => {
        await mkdir(path.dirname(file), { mode: 0o700, recursive: true });
        // Whole or not at all: a cut in between leaves the old one, and no other writer shares the part.
        const part = `${file}.${randomUUID()}.part`;
        try {
          await writeFile(part, JSON.stringify(days), {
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
export const ResetDays = Context.Reference<Option.Option<DaysFile>>(
  "gateway/ResetDays",
  { defaultValue: () => Option.none() }
);

/** The gateway's own, in GATEWAY_DATA_DIR. */
export const resetDays = Effect.gen(function* openDays() {
  const given = yield* ResetDays;
  const beside = path.dirname(yield* HistoryFile);
  return Option.getOrElse(given, () =>
    daysFile(path.join(beside, "resets-when-empty.json"))
  );
});
