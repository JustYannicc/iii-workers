// What the plugin keeps in its data.json, read back through a schema: a file edited by hand, or
// written by an older version, decodes or starts fresh, never half.
import * as Schema from "effect/Schema";

import { emptyState } from "./types.ts";
import type { SyncState } from "./types.ts";

const Baseline = Schema.Struct({ at: Schema.String, blob: Schema.String });

const State = Schema.Struct({
  files: Schema.Record(Schema.String, Baseline),
  frozen: Schema.Record(Schema.String, Schema.String),
  head: Schema.NullOr(Schema.String),
  pending: Schema.NullOr(
    Schema.Struct({
      base: Schema.NullOr(Schema.String),
      operation: Schema.String,
      sent: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
    })
  ),
});

const Settings = Schema.Struct({
  device: Schema.optionalKey(Schema.String),
  maxFileBytes: Schema.optionalKey(Schema.Int),
  name: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});

const Saved = Schema.Struct({
  settings: Schema.optionalKey(Settings),
  state: Schema.optionalKey(State),
});

export type SavedSettings = typeof Settings.Type;

/** Reads the plugin's data.json as it was saved, at the boundary where Obsidian hands it over. */
export const decodeSaved = Schema.decodeUnknownOption(Saved);

/** The decoded data, or nothing saved yet when it did not decode. */
export const savedOrFresh = (
  found: ReturnType<typeof decodeSaved>
): { settings: SavedSettings; state: SyncState } =>
  found._tag === "Some"
    ? {
        settings: found.value.settings ?? {},
        state: found.value.state ?? emptyState,
      }
    : { settings: {}, state: emptyState };
