// What a source serves, under its own worker's name `chat-history-<source>`: the layer finds a
// source by these ids, the way `judge` finds `judge-<name>::evaluate`. A source worker defines
// them with `sourceContracts("<source>")` and serves `describe`, `import` and the actions it can
// do; the layer calls the same contracts by name.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { sourceWorker } from "../history.ts";
import type { Source } from "../history.ts";
import { ActionFailed, ImportFailed } from "./failures.ts";
import type { Action } from "./shapes.ts";
import { Count, ImportResult, optional, SourceDescription } from "./shapes.ts";

export const ImportInput = Schema.Struct({
  file: optional(
    Schema.NonEmptyString,
    "Which export the source imports, by the name it lists in `waiting`. The newest unless given."
  ),
  keepMissing: optional(
    Schema.Boolean,
    "Keep conversations the export no longer has. Unless given: false for a whole export, true for one part of a split export or one with entries that could not be read."
  ),
});

export const ActionInput = Schema.Struct({
  conversationId: optional(
    Schema.NonEmptyString,
    "The conversation, for an action on one; absent for one on the whole account."
  ),
  message: optional(
    Schema.NonEmptyString,
    "For continue: what the person says next."
  ),
  project: optional(
    Schema.NonEmptyString,
    "For move: the project to move it into."
  ),
  title: optional(Schema.NonEmptyString, "For rename: the new title."),
});

export const ActionResult = Schema.Struct({
  links: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ conversationId: Schema.String, url: Schema.String })
    )
  ).annotate({
    description: "For shared-links: every shared link and its conversation.",
  }),
  url: Schema.NullOr(Schema.String).annotate({
    description:
      "For share: the link that shows the conversation; for continue: the conversation.",
  }),
});

/** The contracts of one source. */
export const sourceContracts = (source: Source) => {
  const worker = sourceWorker(source);
  const action = (name: Action) =>
    defineFunction({
      description: `Does ${name} in the assistant itself; chat-history::${name} calls it when describe says it can.`,
      error: ActionFailed,
      id: `${worker}::${name}`,
      input: ActionInput,
      internal: true,
      output: ActionResult,
    });
  return {
    actions: {
      archive: action("archive"),
      "archive-all": action("archive-all"),
      continue: action("continue"),
      delete: action("delete"),
      "delete-all": action("delete-all"),
      move: action("move"),
      rename: action("rename"),
      share: action("share"),
      "shared-links": action("shared-links"),
      unarchive: action("unarchive"),
      unshare: action("unshare"),
    } satisfies Record<Action, ReturnType<typeof action>>,
    forgetExports: defineFunction({
      description: `Deletes every export of ${source} the source holds (its stored files). chat-history::forget-all calls it.`,
      error: ImportFailed,
      id: `${worker}::forget-exports`,
      input: Schema.Struct({}),
      internal: true,
      output: Schema.Struct({ deleted: Count }),
    }),
    describe: defineFunction({
      description: `What the ${source} source is: how it reaches the assistant, which exports wait, what it can do beyond reading. chat-history finds sources by this id.`,
      id: `${worker}::describe`,
      input: Schema.Struct({}),
      internal: true,
      output: SourceDescription,
      readOnly: true,
    }),
    import: defineFunction({
      description: `Reads the ${source} conversations a person has and hands them to chat-history's index (chat-history::ingest::*).`,
      error: ImportFailed,
      id: `${worker}::import`,
      input: ImportInput,
      internal: true,
      output: ImportResult,
    }),
  };
};
