// What the plugin keeps in its data.json, read back through a schema: a file edited by hand, or
// written by an older version, decodes or starts fresh, never half.
import * as Schema from "effect/Schema";

import type { SyncState } from "./types.ts";

const Baseline = Schema.Struct({ at: Schema.String, blob: Schema.String });

const State = Schema.Struct({
  behind: Schema.Record(
    Schema.String,
    Schema.Struct({ at: Schema.String, blob: Schema.NullOr(Schema.String) })
  ),
  files: Schema.Record(Schema.String, Baseline),
  frozen: Schema.Record(
    Schema.String,
    Schema.Struct({
      blob: Schema.NullOr(Schema.String),
      commit: Schema.String,
      conflict: Schema.String,
    })
  ),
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

// The state is kept per engine address: another engine's revisions mean nothing to this one.
const Saved = Schema.Struct({
  settings: Schema.optionalKey(Settings),
  states: Schema.optionalKey(Schema.Record(Schema.String, State)),
});

export type SavedSettings = typeof Settings.Type;

export interface SavedData {
  readonly settings: SavedSettings;
  readonly states: Readonly<Record<string, SyncState>>;
}

/** Reads the plugin's data.json as it was saved, at the boundary where Obsidian hands it over. */
export const decodeSaved = Schema.decodeUnknownOption(Saved);

/** The decoded data, or nothing saved yet when it did not decode. */
export const savedOrFresh = (
  found: ReturnType<typeof decodeSaved>
): SavedData =>
  found._tag === "Some"
    ? { settings: found.value.settings ?? {}, states: found.value.states ?? {} }
    : { settings: {}, states: {} };
