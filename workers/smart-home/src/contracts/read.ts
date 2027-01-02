/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Reading the home: its backends, areas, devices, states, the actions it offers, history and
// pictures. A list asks every backend and answers what each gave, with a problem for each that
// could not.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Failure, Unavailable } from "./errors.ts";
import {
  ActionField,
  ActionId,
  Area,
  BackendId,
  Device,
  Floor,
  HistoryPoint,
  HomeId,
  Kind,
  NextCursor,
  optional,
  paging,
  State,
} from "./shapes.ts";

/** A backend that could not answer, and why. */
export const Problem = Schema.Struct({
  backend: Schema.String,
  reason: Schema.String,
});
export const problems = Schema.Array(Problem).annotate({
  description: "A backend that could not answer, and why.",
});

export const listBackends = defineFunction({
  description:
    "Lists the backends behind the home (such as home-assistant): whether each is connected, its version, and whether it serves this layer's contract.",
  error: Unavailable,
  id: "smart-home::backends::list",
  title: "Check home backends",
  input: Schema.Struct({}),
  output: Schema.Struct({
    problems,
    backends: Schema.Array(
      Schema.Struct({
        backend: BackendId,
        connected: Schema.Boolean,
        contract: Schema.NullOr(Schema.Int),
        entities: Schema.Int,
        reason: Schema.NullOr(Schema.String).annotate({
          description: "Why it is not connected or not used, when it is not.",
        }),
        usable: Schema.Boolean.annotate({
          description:
            "Whether the layer uses it: connected and on this contract.",
        }),
        version: Schema.NullOr(Schema.String),
      })
    ),
    contract: Schema.Int.annotate({
      description: "The provider contract this layer speaks.",
    }),
  }),
  readOnly: true,
});

export const listAreas = defineFunction({
  description:
    "Lists the home's areas (rooms) a page at a time, and every floor on each page, with their ids. Areas are how devices and states are grouped.",
  id: "smart-home::areas::list",
  title: "List areas",
  input: Schema.Struct({ ...paging }),
  output: Schema.Struct({
    areas: Schema.Array(Area),
    floors: Schema.Array(Floor),
    next_cursor: NextCursor,
    problems,
  }),
  readOnly: true,
});

export const listDevices = defineFunction({
  description:
    "Lists devices, each with its area and the entities it offers, a page at a time. Filter by area or by words in the name, manufacturer or model.",
  id: "smart-home::devices::list",
  title: "List devices",
  input: Schema.Struct({
    area: optional(HomeId, "Only devices in this area."),
    query: optional(
      Schema.NonEmptyString,
      "Only devices whose name, manufacturer or model holds these words."
    ),
    ...paging,
  }),
  output: Schema.Struct({
    devices: Schema.Array(Device),
    next_cursor: NextCursor,
    problems,
  }),
  readOnly: true,
});

export const getDevice = defineFunction({
  description:
    "Reads one device and the current state of each of its entities.",
  error: Failure,
  id: "smart-home::devices::get",
  title: "Get a device",
  input: Schema.Struct({ device: HomeId }),
  output: Schema.Struct({ device: Device, states: Schema.Array(State) }),
  readOnly: true,
});

export const listStates = defineFunction({
  description:
    "Reads current states, a page at a time: every entity, or filtered by area, device, kind, entities or words in the name. What a view of the home draws from.",
  id: "smart-home::states::list",
  title: "List entity states",
  input: Schema.Struct({
    area: optional(HomeId, "Only this area."),
    device: optional(HomeId, "Only this device."),
    entities: optional(Schema.Array(HomeId), "Only these entities."),
    kind: optional(Kind, "Only this kind, such as light or sensor."),
    query: optional(
      Schema.NonEmptyString,
      "Only entities whose name or id holds these words."
    ),
    ...paging,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    problems,
    states: Schema.Array(State),
  }),
  readOnly: true,
});

export const getState = defineFunction({
  description: "Reads one entity's current state and attributes.",
  error: Failure,
  id: "smart-home::states::get",
  title: "Get an entity’s state",
  input: Schema.Struct({ entity: HomeId }),
  output: State,
  readOnly: true,
});

export const ActionInfo = Schema.Struct({
  action: ActionId,
  backend: BackendId,
  fields: Schema.Array(ActionField).annotate({
    description: "What goes in data.",
  }),
  kinds: Schema.Array(Kind).annotate({
    description: "Kinds of entity it acts on; empty when it takes no target.",
  }),
  returnsResponse: Schema.Boolean.annotate({
    description: "Whether it can answer with data (pass response: true).",
  }),
  sensitive: Schema.Boolean.annotate({
    description:
      "True when the action itself requires approval. Even when false, the targets and data can still require approval.",
  }),
});
export type ActionInfo = typeof ActionInfo.Type;

export const listActions = defineFunction({
  description:
    "Lists the actions the home offers (light.turn_on, vacuum.clean_area, …) with the data each takes and whether it always needs a person.",
  id: "smart-home::actions::list",
  title: "List home actions",
  input: Schema.Struct({
    kind: optional(Kind, "Only this kind's actions."),
    ...paging,
  }),
  output: Schema.Struct({
    actions: Schema.Array(ActionInfo),
    next_cursor: NextCursor,
    problems,
  }),
  readOnly: true,
});

export const history = defineFunction({
  description:
    "Reads how entities' states changed over a time window, oldest first: when the washer ran, how warm the bedroom was overnight. A page holds one backend's entities.",
  error: Failure,
  id: "smart-home::history",
  title: "Read state history",
  input: Schema.Struct({
    attributes: optional(
      Schema.Boolean,
      "Include attributes with each change; off unless given, which is much smaller."
    ),
    entities: Schema.Array(HomeId).check(Schema.isMinLength(1)),
    from: optional(
      Schema.String,
      "Start (ISO 8601); the historyHours setting back from now unless given."
    ),
    to: optional(Schema.String, "End (ISO 8601); now unless given."),
    ...paging,
  }),
  output: Schema.Struct({
    entities: Schema.Array(
      Schema.Struct({ changes: Schema.Array(HistoryPoint), entity: HomeId })
    ),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const image = defineFunction({
  description:
    "Takes the current picture of a camera or image entity, such as a camera or a vacuum's map, into the machine's configured iii storage bucket under a random recorded key, then answers its bucket, key, type and size. Call smart-home::image::link for a link that opens one recorded picture for pictures.minutes; anyone holding it can open it until then.",
  error: Failure,
  id: "smart-home::image",
  title: "Take a picture",
  input: Schema.Struct({ entity: HomeId }),
  output: Schema.Struct({
    bucket: Schema.String,
    entity: HomeId,
    key: Schema.String.annotate({
      description: "The random key of this picture in the bucket.",
    }),
    mimeType: Schema.String,
    size: Schema.Int.annotate({ description: "The picture's size in bytes." }),
  }),
  readOnly: true,
});

export const imageLink = defineFunction({
  description:
    "Returns a link for a recorded picture that has not expired; anyone holding it can open it until its pictures.minutes lifetime ends.",
  error: Failure,
  id: "smart-home::image::link",
  title: "Get a link to a picture",
  input: Schema.Struct({
    key: Schema.String.annotate({
      description: "A key returned by smart-home::image.",
    }),
  }),
  output: Schema.Struct({
    expires: Schema.String.annotate({
      description: "When the link stops opening the picture (ISO 8601).",
    }),
    url: Schema.String.annotate({
      description: "A signed link anyone holding it can use until expires.",
    }),
  }),
  readOnly: true,
});
