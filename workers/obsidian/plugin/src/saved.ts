// What the plugin keeps in its data.json, read back through a schema: a file edited by hand, or
// written by an older version, decodes or starts fresh, never half.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { SyncState } from "./types.ts";

const Baseline = Schema.Struct({ at: Schema.String, blob: Schema.String });

// Added after the first version: missing in data an older version saved, and read as nothing kept.
const nothingKept = Effect.succeed({});

const Applying = Schema.Record(
  Schema.String,
  Schema.Struct({ at: Schema.String, target: Schema.NullOr(Schema.String) })
).pipe(Schema.withDecodingDefaultKey(nothingKept));

const Refused = Schema.Record(Schema.String, Schema.NullOr(Schema.String)).pipe(
  Schema.withDecodingDefaultKey(nothingKept)
);

const State = Schema.Struct({
  applying: Applying,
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
  recheck: Schema.Array(Schema.String),
  refused: Refused,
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

/** Trailing slashes of the address part of a state's key (`<address> <device id>`). */
const SLASHES_BEFORE_DEVICE = /\/+(?= [^ ]*$)/u;

/**
 * The state kept under `key`, or under the same address with trailing slashes, as a version that
 * kept them saved it; undefined when there is none.
 */
export const stateUnder = (
  states: Readonly<Record<string, SyncState>>,
  key: string
) =>
  states[key] ??
  Object.entries(states).find(
    ([saved]) => saved.replace(SLASHES_BEFORE_DEVICE, "") === key
  )?.[1];
