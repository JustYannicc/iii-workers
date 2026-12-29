/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes of a home, the same whichever backend holds it: areas on floors, devices in areas,
// entities on devices, each entity with one state. At the layer every id is `<backend>:<id>`,
// the backend's own id behind the name of the worker that serves it, such as
// `home-assistant:light.ceiling`; a backend speaks its own ids and the layer adds the name.
import { Schema } from "effect";

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A backend: the name of the worker that serves it. */
export const BackendId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*$/u)
).annotate({
  description: "A backend, named as its worker is, such as home-assistant.",
});

// A backend's own id: plain parts (letters, digits, `_`) joined by single `.` or `-`. No `/`,
// `..`, `?`, `#`, `%`, `:` or space, so no id can become a path, a query or another backend's id,
// whatever a backend does with it.
const PLAIN = "[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*";

/** An id at the layer: the backend's name, a colon, and the backend's own id. */
export const HomeId = Schema.String.check(
  Schema.isPattern(new RegExp(`^[a-z][a-z0-9-]*:${PLAIN}$`, "u"))
).annotate({
  description:
    "An id as `<backend>:<the backend's own id>`, such as home-assistant:light.ceiling.",
});

// One string field in the settings editor, whether it names a kind or a single entity.
export const KindOrEntity = Schema.String.check(
  Schema.isPattern(
    new RegExp(`^(?:[a-z0-9_]+|[a-z][a-z0-9-]*:[a-z0-9_]+\\.${PLAIN})$`, "u")
  )
);

/** An id as one backend writes it, passed back as it is. */
export const LocalId = Schema.String.check(
  Schema.isPattern(new RegExp(`^${PLAIN}$`, "u"))
).annotate({
  description:
    "A backend's own id: letters, digits and `_`, in parts joined by `.` or `-`.",
});

/** What kind of thing an entity is, and the first part of the actions it takes. */
export const Kind = Schema.String.check(
  Schema.isPattern(/^[a-z0-9_]+$/u)
).annotate({
  description:
    "light, switch, climate, cover, lock, media_player, vacuum, sensor, scene, script, …",
});

export const ActionId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9_]+\.[a-z0-9_]+$/u)
).annotate({
  description:
    "An action, as kind.verb (light.turn_on), or as a backend's own command (an integration's).",
});

export const Attributes = Schema.Record(Schema.String, Schema.Json).annotate({
  description: "Everything else the entity reports, as the backend names it.",
});

/** One page of a list: pass next_cursor back as cursor for the next. */
export const paging = {
  cursor: optional(Schema.String, "next_cursor from the previous page."),
  limit: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 5000, minimum: 1 })),
    "Most to return, 100 unless given."
  ),
};
export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass it as cursor for the next page; null on the last.",
});

export const Floor = Schema.Struct({
  id: Schema.String,
  level: Schema.NullOr(Schema.Int),
  name: Schema.String,
});
export type Floor = typeof Floor.Type;

export const Area = Schema.Struct({
  aliases: Schema.Array(Schema.String),
  floor: Schema.NullOr(Schema.String).annotate({
    description: "The floor's id, or null.",
  }),
  id: Schema.String,
  name: Schema.String,
});
export type Area = typeof Area.Type;

export const Device = Schema.Struct({
  area: Schema.NullOr(Schema.String).annotate({
    description:
      "The area's id; a part of a device without one is in its parent's.",
  }),
  entities: Schema.Array(Schema.String).annotate({
    description: "The entities the device offers.",
  }),
  id: Schema.String,
  manufacturer: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  name: Schema.String,
  parent: Schema.NullOr(Schema.String).annotate({
    description:
      "The device this one is a part of, such as one channel of a relay.",
  }),
  via: Schema.NullOr(Schema.String).annotate({
    description: "The hub or bridge it is reached through, by device id.",
  }),
});
export type Device = typeof Device.Type;

export const State = Schema.Struct({
  area: Schema.NullOr(Schema.String).annotate({
    description: "The entity's area, else its device's, else null.",
  }),
  attributes: Attributes,
  changedAt: Schema.String.annotate({
    description: "When the state last changed (ISO 8601).",
  }),
  device: Schema.NullOr(Schema.String),
  deviceClass: Schema.NullOr(Schema.String).annotate({
    description: "What it measures or is, such as temperature, door, duration.",
  }),
  entity: Schema.String,
  key: Schema.NullOr(Schema.String).annotate({
    description:
      "What its integration calls it whatever its name (remaining_time, program_phase).",
  }),
  kind: Kind,
  name: Schema.String,
  platform: Schema.NullOr(Schema.String).annotate({
    description:
      "The integration it comes from, such as sonos or music_assistant.",
  }),
  state: Schema.String.annotate({
    description: "on, off, 21.5, playing, docked, unavailable, …",
  }),
  unit: Schema.NullOr(Schema.String),
  updatedAt: Schema.String.annotate({
    description: "When the state or an attribute last changed (ISO 8601).",
  }),
});
export type State = typeof State.Type;

/** An id a call acts on: one thing, never a backend's word for all of them or none. */
const TargetId = HomeId.check(
  Schema.makeFilter((id: string) =>
    /:(?:all|none)$/iu.test(id)
      ? "names everything or nothing: name each entity, device or area"
      : undefined
  )
);

export const Target = Schema.Struct({
  areas: optional(Schema.Array(TargetId), "Areas, by id."),
  devices: optional(Schema.Array(TargetId), "Devices, by id."),
  entities: optional(Schema.Array(TargetId), "Entities, by id."),
}).annotate({ description: "What the action acts on." });
export type Target = typeof Target.Type;

/** A change of one entity's state: what smart-home::on-change carries. */
export const Change = Schema.Struct({
  ...State.fields,
  attributesOnly: Schema.Boolean.annotate({
    description: "True when only attributes changed, not the state itself.",
  }),
  previous: Schema.NullOr(Schema.String).annotate({
    description: "The state before, or null when the entity is new.",
  }),
});
export type Change = typeof Change.Type;

export const ActionField = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  example: Schema.NullOr(Schema.Json),
  name: Schema.String,
  required: Schema.Boolean,
});

export const HistoryPoint = Schema.Struct({
  at: Schema.String.annotate({ description: "When (ISO 8601)." }),
  attributes: Schema.optionalKey(Attributes),
  state: Schema.String,
});

/** Something to play, from a search or a browse. */
export const Found = Schema.Struct({
  canPlay: Schema.Boolean,
  id: Schema.String.annotate({
    description: "Pass to smart-home::media::play as media.",
  }),
  kind: Schema.NullOr(Schema.String),
  subtitle: Schema.NullOr(Schema.String),
  title: Schema.String,
  type: Schema.NullOr(Schema.String).annotate({
    description: "Pass to play as type.",
  }),
});
export type Found = typeof Found.Type;
