// What a person can change in iii while the worker runs. Every field needs a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { TOKENS } from "./daily.ts";

const isTimeZone = (zone: string): boolean => {
  try {
    return (
      new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
        .timeZone !== ""
    );
  } catch {
    return false;
  }
};

// Runs of Y, M and D outside [brackets] must each be a token formatDate knows; MMMM (December)
// would otherwise pass as MM twice and name the daily note 1212.
const hasOnlyKnownTokens = (pattern: string): boolean =>
  (pattern.replaceAll(/\[[^\]]*\]/gu, "").match(/Y+|M+|D+/gu) ?? []).every(
    (run) => (TOKENS as readonly string[]).includes(run)
  );

export const settings = defineSettings({
  description:
    "Which folder of notes the worker offers, and how it finds daily notes.",
  schema: Schema.Struct({
    dailyFolder: Schema.String.annotate({
      description:
        "The folder daily notes are in, relative to the notes folder, such as Daily. Empty for the top level. Obsidian's Daily notes option of the same name.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    dailyFormat: Schema.String.check(
      // The engine's JSON Schema validator refuses `[` unescaped inside a class.
      // oxlint-disable-next-line no-useless-escape -- the escapes are for the engine, not for JavaScript.
      Schema.isPattern(/^(?:[YMD]+|\[[^\]]*\]|[^A-Za-z\[\]])+$/u),
      Schema.makeFilter(
        (pattern: string) =>
          hasOnlyKnownTokens(pattern) ||
          "only YYYY, YY, MM, M, DD and D; MMM, MMMM and DDDD are not supported"
      )
    )
      .annotate({
        description:
          "A daily note's name as a date pattern: YYYY, YY, MM, M, DD, D, other characters as they are (a / makes folders), letters in [brackets], such as YYYY-MM-DD. Obsidian's Daily notes Date format, in this subset.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("YYYY-MM-DD"))),
    excluded: Schema.Array(Schema.String)
      .annotate({
        description:
          "Folders left out of list, search and backlinks, relative to the notes folder, such as Templates. Folders whose name starts with a dot are always left out.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    agentName: Schema.NonEmptyString.annotate({
      description:
        "The name an agent's changes carry in the vault's history, such as Agent or Claude.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("Agent"))),
    maxFileBytes: Schema.Int.check(
      Schema.isBetween({ maximum: 1_073_741_824, minimum: 1 })
    )
      .annotate({
        description:
          "The largest file a device may push, in bytes; larger ones stay on the device.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(52_428_800))),
    folder: Schema.String.annotate({
      description:
        "The absolute path of the vault folder on the machine this worker runs on. The worker keeps it as a Git repository (made on first use) and is its only writer. Empty until set: every function fails with FolderNotSet.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    searchLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 200, minimum: 1 })
    )
      .annotate({
        description:
          "How many notes obsidian::search returns when the call does not say.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    timeZone: Schema.String.check(
      Schema.makeFilter(
        (zone: string) => isTimeZone(zone) || "an IANA time zone"
      )
    )
      .annotate({
        description:
          "The time zone that decides which day is today for the daily note, such as America/Chicago.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("UTC"))),
  }),
});

export type Settings = typeof settings.schema.Type;
