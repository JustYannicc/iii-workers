// Kinds of device with primitives of their own: vacuums, and appliances that run programmes.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  BackendFailed,
  NotFound,
  Refused,
  Sensitive,
  Unavailable,
} from "./errors.ts";
import { problems } from "./read.ts";
import { HomeId, NextCursor, optional, paging } from "./shapes.ts";

const write = { facts: () => ({ effect: "write" as const }) };

export const Vacuum = Schema.Struct({
  area: Schema.NullOr(Schema.String),
  battery: Schema.NullOr(Schema.Finite),
  canCleanAreas: Schema.Boolean.annotate({
    description:
      "Whether it cleans named areas (smart-home::vacuums::clean with areas).",
  }),
  device: Schema.NullOr(Schema.String),
  entity: HomeId,
  fanSpeed: Schema.NullOr(Schema.String),
  fanSpeeds: Schema.Array(Schema.String),
  map: Schema.NullOr(HomeId).annotate({
    description:
      "Its map, a camera or image entity: read it with smart-home::image.",
  }),
  name: Schema.String,
  state: Schema.String.annotate({
    description: "cleaning, docked, returning, paused, idle, error.",
  }),
});

export const listVacuums = defineFunction({
  description:
    "Lists the vacuums and mowers with their state, battery, fan speeds, map and whether they clean by area.",
  error: Unavailable,
  id: "smart-home::vacuums::list",
  title: "List vacuums and mowers",
  input: Schema.Struct({ ...paging }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    problems,
    vacuums: Schema.Array(Vacuum),
  }),
  readOnly: true,
});

export const clean = defineFunction({
  description:
    "Starts a vacuum everywhere or in the given rooms. Even exempt vacuums need approval to start when presence is hidden by default. On Sensitive, use smart-home::actions::ask for vacuum.start or vacuum.clean_area before smart-home::actions::call-sensitive.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::vacuums::clean",
  title: "Start cleaning",
  input: takesOnly(
    Schema.Struct({
      areas: optional(
        Schema.Array(HomeId).check(Schema.isMinLength(1)),
        "Only these areas, by id."
      ),
      fanSpeed: optional(Schema.String, "One of the vacuum's fanSpeeds."),
      vacuum: HomeId,
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({ vacuum: Vacuum }),
});

export const commandVacuum = defineFunction({
  description:
    "Sends a vacuum home to its dock, or pauses, stops or locates it. Each change needs approval by default.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::vacuums::command",
  title: "Control a vacuum or mower",
  input: takesOnly(
    Schema.Struct({
      command: Schema.Literals(["dock", "pause", "stop", "locate"]),
      vacuum: HomeId,
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({ vacuum: Vacuum }),
});

export const Appliance = Schema.Struct({
  area: Schema.NullOr(Schema.String),
  device: Schema.NullOr(Schema.String),
  entities: Schema.Array(HomeId).annotate({
    description: "The entities it was read from.",
  }),
  finishesAt: Schema.NullOr(Schema.String).annotate({
    description: "When the programme ends (ISO 8601), when known.",
  }),
  manufacturer: Schema.NullOr(Schema.String),
  name: Schema.String,
  phase: Schema.NullOr(Schema.String),
  program: Schema.NullOr(Schema.String),
  remainingMinutes: Schema.NullOr(Schema.Finite),
  status: Schema.NullOr(Schema.String),
});

export const appliances = defineFunction({
  description:
    "Lists appliances that run programmes (washer, dryer, dishwasher, oven, steamer) with status, programme, phase, minutes left and when they finish.",
  error: Unavailable,
  id: "smart-home::appliances::list",
  title: "Check appliance programs",
  input: Schema.Struct({ ...paging }),
  output: Schema.Struct({
    appliances: Schema.Array(Appliance),
    problems,
    next_cursor: NextCursor,
  }),
  readOnly: true,
});
