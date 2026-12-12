// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field has a default.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { EVERYDAY, Everyday } from "./everyday.ts";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Patterns = (description: string) =>
  Schema.Array(Schema.String).annotate({ description });

export const Sensitive = Schema.Struct({
  everyday: withDefault(
    Schema.Array(Everyday).annotate({
      description:
        "The actions that run without asking, each with the data keys it may carry and what each may hold. Any other action, any other key, any value outside needs a person; the rules below still apply to these.",
    }),
    EVERYDAY
  ),
  trusted: withDefault(
    Patterns(
      "What runs actions of its author's choosing (scripts, automations, template entities, scenes a backend cannot see into), and the switches and remotes, that an agent may run without asking, by entity id (or, for switches and remotes, area id) with * for any run of characters. Others need a person. Trust never reaches what the floor in code guards."
    ),
    []
  ),
  actions: withDefault(
    Patterns(
      "Actions that could do harm even when everyday names them, as kind.verb with * for any run of characters. Added to the floor in code (src/floor.ts), which no setting lowers."
    ),
    []
  ),
  away: withDefault(
    Patterns(
      "Actions that could do harm only when nobody is home (no person.* is home)."
    ),
    [
      "vacuum.start",
      "vacuum.start_pause",
      "vacuum.clean_*",
      "vacuum.send_command",
      "lawn_mower.start_mowing",
    ]
  ),
  entities: withDefault(
    Patterns(
      "Entities any action on which could do harm, with * for any run of characters. Added to the floor in code (src/floor.ts), which no setting lowers."
    ),
    []
  ),
  setpoint: withDefault(
    Schema.Struct({
      heating: Schema.Struct({ max: Schema.Finite, min: Schema.Finite }),
      hotWater: Schema.Struct({ max: Schema.Finite, min: Schema.Finite }),
    }).annotate({
      description:
        "The setpoints that run without asking, in °C: heating (climate) and hot water (water_heater). A setpoint is read in the unit its entity reports and converted; one whose entity reports no unit, or outside the range, needs a person.",
    }),
    { heating: { max: 30, min: 5 }, hotWater: { max: 60, min: 40 } }
  ),
  deviceClasses: withDefault(
    Patterns(
      "Kinds of entity any action on which could do harm, as kind.device_class, such as cover.garage. Added to the floor in code (src/floor.ts), which no setting lowers."
    ),
    []
  ),
});

export const Appliances = Schema.Struct({
  finish: withDefault(
    Patterns(
      "Entity ids or keys of a timestamp sensor saying when a programme ends."
    ),
    ["*finish*", "*end_time*", "*programme_end*", "*program_end*"]
  ),
  phase: withDefault(Patterns("Keys of a programme's phase."), [
    "*phase*",
    "*step*",
  ]),
  program: withDefault(Patterns("Keys of the running programme."), [
    "*program*",
    "*programme*",
  ]),
  remaining: withDefault(
    Patterns("Keys of a duration sensor saying how long a programme has left."),
    ["*remaining*", "*time_left*"]
  ),
  status: withDefault(Patterns("Keys of an appliance's status."), [
    "*status*",
    "*operation_state*",
    "*state*",
  ]),
});

export const settings = defineSettings({
  description:
    "Which actions run without asking and which need a person, which changes home::on-change raises, how long a backend may take, and accepted picture size and lifetime.",
  schema: Schema.Struct({
    appliances: withDefault(Appliances, {}),
    attributeChanges: withDefault(
      Patterns(
        "Kinds whose attribute-only changes (a light dimmed, a new song) home::on-change raises; others raise only when the state itself changes."
      ),
      [
        "light",
        "climate",
        "cover",
        "fan",
        "media_player",
        "vacuum",
        "water_heater",
        "humidifier",
      ]
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 1 })
      ).annotate({
        description:
          "How long a quote from home::actions::ask stays usable for a person to allow.",
      }),
      15
    ),
    pictures: withDefault(
      Schema.Struct({
        maxBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description: "The largest picture size accepted, in bytes.",
        }),
        minutes: Schema.Int.check(
          Schema.isBetween({ maximum: 60, minimum: 1 })
        ).annotate({
          description:
            "How long home::image::link can open a picture, and how long before stored pictures are swept.",
        }),
      }),
      { maxBytes: 10 * 1024 * 1024, minutes: 10 }
    ),
    historyHours: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 8760, minimum: 1 })
      ).annotate({
        description: "How far back home::history reads when not told.",
      }),
      24
    ),
    ignore: withDefault(
      Patterns(
        "Entities home::on-change never raises, with * for any run of characters."
      ),
      ["sun.*", "update.*", "sensor.*_last_seen", "sensor.*_rssi"]
    ),
    sensitive: withDefault(Sensitive, {}),
    readLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 500_000, minimum: 100 })
      ).annotate({
        description:
          "Most states, devices, areas or actions the layer reads from one backend to answer a list. A backend such as Home Assistant answers its states whole, so a page is cut from everything read; past this the backend is listed under problems instead.",
      }),
      20_000
    ),
    timeoutSeconds: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 120, minimum: 1 })).annotate(
        {
          description: "How long the layer waits for a backend to answer.",
        }
      ),
      10
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
