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
    binDays: Schema.Int.check(Schema.isBetween({ maximum: 3650, minimum: 1 }))
      .annotate({
        title: "Keep deleted notes (days)",
        description:
          "How long a note you deleted in Obsidian can still come back before it is erased for good, so a smaller number erases what is older within the hour, while what an agent deleted stays until you say so.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    dailyFolder: Schema.String.annotate({
      title: "Daily notes folder",
      description:
        "The vault folder daily notes are in, such as Daily, or empty for the top level.",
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
        title: "Daily note name",
        description:
          "How daily notes are named, as a date pattern such as YYYY-MM-DD, with / for folders and fixed words in [brackets].",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("YYYY-MM-DD"))),
    excluded: Schema.Array(Schema.String)
      .annotate({
        title: "Excluded folders",
        description:
          "Folders left out of lists, search, tags, the graph and backlinks, such as Templates, although their notes can still be opened by name.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    agentsFolder: Schema.String.check(
      Schema.makeFilter(
        (name: string) =>
          (!/[/\\\0]/u.test(name) &&
            !name.startsWith(".") &&
            name.trim() === name) ||
          "one folder's name, without a slash and not starting with a dot"
      )
    )
      .annotate({
        title: "Agents' folder",
        description:
          "The folder agents make their own notes in, marked as unchecked until you move them out, or empty to let agents make notes anywhere without a mark.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    agentName: Schema.NonEmptyString.annotate({
      title: "Agent name in history",
      description:
        "The name the vault's history shows for changes agents make from now on.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("Agent"))),
    maxFileBytes: Schema.Int.check(
      Schema.isBetween({ maximum: 1_073_741_824, minimum: 1 })
    )
      .annotate({
        title: "Largest file (bytes)",
        description:
          "Refuse files larger than this from your devices, so they stay on the device without syncing.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(52_428_800))),
    format: Schema.Literals(["plain", "knowledge"])
      .annotate({
        title: "Note format",
        description:
          "How notes are kept: plain takes any Markdown, while knowledge wants a type in every note agents write and marks who wrote it and whether you have checked it (Open Knowledge Format).",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("plain" as const))),
    personName: Schema.NonEmptyString.annotate({
      title: "Your name on checked notes",
      description:
        "The name a note gets when you say on the Notes page that you have checked it, in the knowledge format.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("me"))),
    folder: Schema.String.annotate({
      title: "Vault folder",
      description:
        "The full path of your vault on the machine this worker runs on, which it turns into a Git repository, or empty to refuse every call.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    searchLimit: Schema.Int.check(
      Schema.isBetween({ maximum: 200, minimum: 1 })
    )
      .annotate({
        title: "Search results",
        description:
          "How many notes a search returns when a call does not say.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    timeZone: Schema.String.check(
      Schema.makeFilter(
        (zone: string) => isTimeZone(zone) || "an IANA time zone"
      )
    )
      .annotate({
        title: "Time zone",
        description:
          "The time zone used for deciding which daily note is today's, such as Europe/Berlin.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("UTC"))),
  }),
});

export type Settings = typeof settings.schema.Type;
