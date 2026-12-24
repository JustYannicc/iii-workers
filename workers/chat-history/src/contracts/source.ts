// What a source serves, under its own worker's name `chat-history-<source>`: the layer finds a
// source by these ids, the way `judge` finds `judge-<name>::evaluate`. A source worker defines
// them with `sourceContracts("<source>")` and serves `describe`, `import` and `forget-exports`; the
// layer calls the same contracts by name.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { sourceWorker } from "../history.ts";
import type { Source } from "../history.ts";
import { ImportFailed, OlderExport } from "./failures.ts";
import { Count, ImportResult, optional, SourceDescription } from "./shapes.ts";

export const ExportFile = optional(
  Schema.NonEmptyString,
  "Which export the source imports, by the name it lists in `waiting`. The newest unless given."
);

export const ImportInput = Schema.Struct({
  file: ExportFile,
  keepMissing: optional(
    Schema.Boolean,
    "Keep conversations the export no longer has. Unless given: false for a whole export, true for one part of a split export or one with entries that could not be read."
  ),
  notBefore: optional(
    Count,
    "Unix milliseconds: an export uploaded before it fails with OlderExport, and nothing is read. chat-history::import gives when the last imported one was uploaded."
  ),
});

/** The contracts of one source. */
export const sourceContracts = (source: Source) => {
  const worker = sourceWorker(source);
  return {
    forgetExports: defineFunction({
      description: `Deletes every export of ${source} the source holds (its stored files). chat-history::forget-all calls it.`,
      error: ImportFailed,
      id: `${worker}::forget-exports`,
      input: takesOnly(Schema.Struct({})),
      internal: true,
      output: Schema.Struct({ deleted: Count }),
    }),
    describe: defineFunction({
      description: `What the ${source} source is: how it reaches the assistant, which exports wait. chat-history finds sources by this id.`,
      id: `${worker}::describe`,
      input: Schema.Struct({}),
      internal: true,
      output: SourceDescription,
      readOnly: true,
    }),
    import: defineFunction({
      description: `Reads the ${source} conversations a person has and hands them to chat-history's index (chat-history::ingest::*).`,
      error: Schema.Union([ImportFailed, OlderExport]),
      id: `${worker}::import`,
      input: takesOnly(ImportInput),
      internal: true,
      // chat-history::import says which exports it may take; an upload is the person's own.
      onBehalf: "nobody_else",
      output: ImportResult,
    }),
  };
};
