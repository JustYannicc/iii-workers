/* oxlint-disable max-classes-per-file -- the two ways a reload fails, one line each. */
// A worker's entry in iii's configuration worker: its contracts (iii 0.27), the JSON Schema the
// console builds its form from, and the rule that turns a stored value into settings.
import { Config, Effect, Schedule, Schema, SchemaAST } from "effect";

import { defineFunction } from "./contract.ts";
import type { WireSchema } from "./contract.ts";
import { unfit } from "./invalid-input.ts";
import { jsonFormat } from "./json-format.ts";

/** A stored value the worker refused: it did not decode, or the configuration worker refused to read it. */
export class SettingsRejected extends Schema.TaggedError<SettingsRejected>()(
  "SettingsRejected",
  { entry: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `settings ${this.entry} refused, keeping the last good value: ${this.reason}`;
  }
}

/** The configuration worker could not be reached (not running yet, the engine away, a timeout). */
export class SettingsUnavailable extends Schema.TaggedError<SettingsUnavailable>()(
  "SettingsUnavailable",
  { entry: Schema.String, code: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `settings ${this.entry} unavailable (${this.code}), keeping the last good value and trying again: ${this.reason}`;
  }
}

// While the configuration worker is away, how often to ask again: from 2 seconds, doubling, to
// once a minute.
export const RETRY = Schedule.min([
  Schedule.exponential("2 seconds"),
  Schedule.spaced("1 minute"),
]);

export const isUnavailable = (failure: unknown) =>
  failure instanceof SettingsUnavailable;

/** Codes that say the configuration worker answered and refused, in any case: trying again changes nothing. */
const REFUSAL = /invalid|forbidden|denied|schema/iu;

/** A failed call to the configuration worker as a refusal or a reason to try again. */
export const classify = (
  entry: string,
  error: { readonly code: string; readonly message: string }
): SettingsRejected | SettingsUnavailable =>
  REFUSAL.test(error.code)
    ? new SettingsRejected({ entry, reason: `${error.code}: ${error.message}` })
    : new SettingsUnavailable({
        code: error.code,
        entry,
        reason: error.message,
      });

export const ensureEntry = defineFunction({
  description: "Create the entry, or refresh its schema and keep its value.",
  id: "configuration::ensure",
  input: Schema.Struct({
    description: Schema.String,
    id: Schema.String,
    initial_value: Schema.Unknown,
    metadata: Schema.Struct({ ui_form: Schema.String }),
    name: Schema.String,
    schema: Schema.Record(Schema.String, Schema.Unknown),
  }),
  output: Schema.Struct({ action: Schema.String }),
});

export const getEntry = defineFunction({
  description: "Read the entry's current value.",
  id: "configuration::get",
  // `raw`: placeholders such as `${TOKEN}` stay as written; a setting never holds a secret's value.
  input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
  output: Schema.Struct({ id: Schema.String, value: Schema.Unknown }),
});

/** What `configuration::on-updated` hands its observers (the fields the reload records). */
export const ConfigChange = Schema.Struct({
  activation_id: Schema.optional(Schema.String),
  caller: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  input: Schema.optional(
    Schema.Struct({
      event_type: Schema.optional(Schema.String),
      id: Schema.optional(Schema.String),
    })
  ),
  invocation_id: Schema.optional(Schema.String),
  started_at_ms: Schema.optional(Schema.Finite),
}).annotate({
  description:
    "The configuration worker's change notice; the reload ignores any value in it and reads the entry itself.",
});

export const ReloadResult = Schema.Struct({
  changed: Schema.Array(Schema.String).annotate({
    description: "The settings whose value changed with this reload.",
  }),
});

/**
 * The entry id: `III_CONFIG_NAME` when Compose names it (`default-<worker>`), else the worker
 * name, as iii's own workers do.
 */
export const entryId = (workerName: string) =>
  Config.String("III_CONFIG_NAME").pipe(
    Config.withDefault(""),
    Effect.map((named) => (named.trim() === "" ? workerName : named.trim())),
    Effect.orDie
  );

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON Schema the console builds its form from, with each field's default filled in. */
export const settingsFormat = (
  schema: Schema.Top,
  defaults: unknown,
  requiredForUse: readonly string[] = [],
  layout: {
    readonly chatModels?: Readonly<Partial<Record<string, string>>>;
    readonly sections?: readonly {
      readonly title: string;
      readonly fields: readonly string[];
    }[];
    readonly readOnlyFields?: readonly string[];
    readonly itemTitles?: Readonly<Partial<Record<string, string>>>;
    readonly emptyWarnings?: Readonly<Partial<Record<string, string>>>;
  } = {}
): Record<string, unknown> => {
  const format = jsonFormat(schema);
  const properties = isObject(format.properties) ? format.properties : {};
  // Effect omits annotations on checks without a JSON Schema equivalent (e.g. time zones).
  const ast = SchemaAST.toEncoded(schema.ast);
  const fields = SchemaAST.isObjects(ast) ? ast.propertySignatures : [];
  const known = isObject(defaults) ? defaults : {};
  const withDefaults = Object.fromEntries(
    Object.entries(properties).map(([key, property]) => {
      if (!isObject(property)) {
        return [key, property];
      }
      const field = fields.find((item) => item.name === key);
      const item = { ...property };
      if (field) {
        const title = SchemaAST.resolveTitle(field.type);
        const description = SchemaAST.resolveDescription(field.type);
        if (title !== undefined) {
          item.title = title;
        }
        if (description !== undefined) {
          item.description = description;
        }
      }
      if (requiredForUse.includes(key)) {
        item["x-required-for-use"] = true;
      }
      if (layout.readOnlyFields?.includes(key) === true) {
        item.readOnly = true;
      }
      if (layout.itemTitles && Object.hasOwn(layout.itemTitles, key)) {
        item["x-item-title"] = layout.itemTitles[key];
      }
      if (layout.emptyWarnings && Object.hasOwn(layout.emptyWarnings, key)) {
        item["x-empty-warning"] = layout.emptyWarnings[key];
      }
      if (layout.chatModels && Object.hasOwn(layout.chatModels, key)) {
        item["x-chat-model-empty"] = layout.chatModels[key];
      }
      if (Object.hasOwn(known, key)) {
        item.default = known[key];
      }
      return [key, item];
    })
  );
  if (layout.sections) {
    format["x-sections"] = layout.sections.map(({ title, fields: keys }) => ({
      title,
      fields: keys,
    }));
  }
  return { ...format, properties: withDefaults };
};

/** Decode a stored value: `null` or a missing entry value means "all defaults". */
export const decodeSettings = <A>(
  schema: WireSchema<A>,
  entry: string,
  stored: unknown
): Effect.Effect<A, SettingsRejected> =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(schema))(stored ?? {}).pipe(
    Effect.mapError(
      (issue) =>
        new SettingsRejected({
          entry,
          reason: unfit(schema, { issue, value: stored }),
        })
    )
  );

/** The top-level settings whose JSON form differs between two encoded values. */
export const changedKeys = (before: unknown, after: unknown): string[] => {
  const a = isObject(before) ? before : {};
  const b = isObject(after) ? after : {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
    .toSorted();
};
