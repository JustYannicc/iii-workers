// What Home Assistant's WebSocket API answers, cut to the fields this worker reads.
import { Effect, Schema } from "effect";
import { Unavailable } from "smart-home/errors";

const Nullable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

export const RawFloorSchema = Schema.Struct({
  floor_id: Schema.String,
  level: Nullable(Schema.Finite),
  name: Schema.String,
});
export type RawFloor = typeof RawFloorSchema.Type;

export const RawAreaSchema = Schema.Struct({
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  area_id: Schema.String,
  floor_id: Nullable(Schema.String),
  name: Schema.String,
});
export type RawArea = typeof RawAreaSchema.Type;

export const RawDeviceSchema = Schema.Struct({
  area_id: Nullable(Schema.String),
  disabled_by: Nullable(Schema.String),
  id: Schema.String,
  manufacturer: Nullable(Schema.String),
  model: Nullable(Schema.String),
  name: Nullable(Schema.String),
  name_by_user: Nullable(Schema.String),
  parent_device_id: Nullable(Schema.String),
  via_device_id: Nullable(Schema.String),
});
export type RawDevice = typeof RawDeviceSchema.Type;

export const RawEntitySchema = Schema.Struct({
  area_id: Nullable(Schema.String),
  device_class: Nullable(Schema.String),
  device_id: Nullable(Schema.String),
  disabled_by: Nullable(Schema.String),
  entity_id: Schema.String,
  hidden_by: Nullable(Schema.String),
  name: Nullable(Schema.String),
  original_device_class: Nullable(Schema.String),
  platform: Schema.optionalKey(Schema.String),
  translation_key: Nullable(Schema.String),
});
export type RawEntity = typeof RawEntitySchema.Type;

export const RawStateSchema = Schema.Struct({
  attributes: Schema.Record(Schema.String, Schema.Json),
  entity_id: Schema.String,
  last_changed: Schema.String,
  last_updated: Schema.String,
  state: Schema.String,
});
export type RawState = typeof RawStateSchema.Type;

export const RawStateChangedSchema = Schema.Struct({
  data: Schema.Struct({
    entity_id: Schema.String,
    new_state: Schema.NullOr(RawStateSchema),
    old_state: Schema.NullOr(RawStateSchema),
  }),
});
export type RawStateChanged = typeof RawStateChangedSchema.Type;

export const RawService = Schema.Struct({
  // Read field by field: a field may be a section holding fields of its own, which a struct
  // decoding would strip.
  fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  response: Schema.optionalKey(Schema.Json),
  target: Schema.optionalKey(Schema.Json),
});

export const RawServicesSchema = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, RawService)
);
export type RawServices = typeof RawServicesSchema.Type;

export const RawHistorySchema = Schema.Record(
  Schema.String,
  Schema.Array(
    Schema.Struct({
      a: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      lc: Schema.optionalKey(Schema.Finite),
      lu: Schema.Finite,
      s: Schema.String,
    })
  )
);

/** Decodes an answer, or says Home Assistant answered in a shape this worker does not know. */
export const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    what: string
  ) =>
  (value: Schema.Json | undefined): Effect.Effect<S["Type"], Unavailable> =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError(
        () =>
          new Unavailable({
            // The issue itself is left out: it quotes the values, which may be a token.
            reason: `Home Assistant answered ${what} in a shape this worker does not know`,
          })
      )
    );
