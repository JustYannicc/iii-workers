/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a backend serves to sit behind the home layer: functions under `<backend>::home::…`,
// marked internal, which the layer finds by id the way iii's `judge` finds its providers. Every
// id a backend takes and gives is its own; the layer adds and strips the `<backend>:` before it.
//
//   import { providerContracts } from "smart-home/contracts";
//   const home = providerContracts("home-assistant");
//   export const infoLive = implement(home.info, () => …);
//
// `CONTRACT` is the version of this contract. A backend answers it from `info`; the layer uses
// only backends that answer the version it speaks, and lists the others with the reason.
//
// What the layer relies on, which every backend does:
// - `act` is sent the entities `reach` reported as `targeted`, by id, never the areas or devices
//   the call named: an area resolved again at `act` could hold what the layer never judged.
// - every operation starts with `fromLayer()` (`smart-home/backend`): any caller but the worker
//   `smart-home` is refused, so nothing reaches the home around the layer's rules. `image` receives a
//   signed PUT address from that caller, so it must not be callable around the layer.
// - `reach` reports every entity a call reaches, each one the call names included, with the
//   members of groups and scenes, and the other players of a speaker group. One whose effect the backend cannot see through (a script, an
//   automation, a template entity, a scene from an integration) is `opaque`, which the layer
//   treats as sensitive; one left out needs a person. A backend that cannot report `hidden`,
//   `siblings` or `opaque` faithfully reports every entity `opaque`, so every call needs a person.
// - Every id it takes and gives is plain parts (`LocalId`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { BackendFailed, NotFound, Refused, Unavailable } from "./errors.ts";
import {
  ActionField,
  ActionId,
  Area,
  Change,
  Device,
  Floor,
  Found,
  HistoryPoint,
  Kind,
  LocalId,
  NextCursor,
  optional,
  paging,
  State,
} from "./shapes.ts";

/** The worker every backend takes `act` and `reach` from, and from no one else. */
export const LAYER = "smart-home";

/** The version of the provider contract this layer speaks. */
// 2: `reach` says which entities the target itself resolves to (`targeted`), and `act` is sent
// exactly those, so what the layer judged is what runs.
export const CONTRACT = 2;

/** The operations, by the part of their id after `<backend>::home::`. */
export const OPERATIONS = [
  "info",
  "areas::list",
  "devices::list",
  "states::list",
  "actions::list",
  "reach",
  "act",
  "history",
  "image",
  "media::search",
  "media::browse",
] as const;
export type Operation = (typeof OPERATIONS)[number];

const PROVIDER_ID = /^(?<backend>[a-z][a-z0-9-]*)::home::(?<operation>.+)$/u;

/** The backend and operation of a function id, when it is one of a backend's. */
export const parseProviderId = (
  id: string
): { backend: string; operation: Operation } | undefined => {
  const groups = PROVIDER_ID.exec(id)?.groups;
  const backend = groups?.backend;
  const operation = OPERATIONS.find((known) => known === groups?.operation);
  return backend === undefined || operation === undefined
    ? undefined
    : { backend, operation };
};

/** What a backend fails with: the layer passes each on as the same failure. */
export const ProviderFailure = Schema.Union([
  Unavailable,
  NotFound,
  Refused,
  BackendFailed,
]);

/** An entity a call reaches, with what the layer's sensitive rules judge it by. */
export const Reached = Schema.Struct({
  deviceClass: Schema.NullOr(Schema.String),
  deviceName: Schema.NullOr(Schema.String).annotate({
    description: "The name of the device it is on, as the person sees it.",
  }),
  dimmable: optional(
    Schema.Boolean,
    "Whether it is a light whose brightness or colour can be set, so no relay that only goes on and off; false or left out when it is not or the backend cannot tell."
  ),
  entity: LocalId,
  area: Schema.NullOr(LocalId).annotate({
    description:
      "Its area (its own, else its device's), for the trusted setting to name.",
  }),
  name: Schema.NullOr(Schema.String).annotate({
    description: "Its own name, as the person sees it (a friendly name).",
  }),
  unit: Schema.NullOr(Schema.String).annotate({
    description:
      "The unit its setpoint is in, such as °C or °F, for a heater or a hot-water tank; null when it has none or the backend cannot tell.",
  }),
  hidden: Schema.Boolean.annotate({
    description:
      "Whether it only stands in for another entity, which hides it (a relay behind a lock), or is the backend's own switch for itself or its add-ons.",
  }),
  kind: Kind,
  opaque: Schema.Boolean.annotate({
    description:
      "Whether it runs actions of its author's choosing when used: a script, an automation, a template entity, a scene the backend cannot see into.",
  }),
  siblings: Schema.Array(
    Schema.Struct({
      deviceClass: Schema.NullOr(Schema.String),
      entity: LocalId,
      kind: Kind,
    })
  ).annotate({
    description: "The other entities on its device: id, kind and device class.",
  }),
  targeted: Schema.Boolean.annotate({
    description:
      "Whether the call's target itself resolves to it (an entity it names, or one in an area or device it names, that the action applies to), which act is then sent by id. False for what is reported only to be judged: a group's or a scene's members, the other players of a speaker group, a script an action runs by name.",
  }),
});
export type Reached = typeof Reached.Type;

/** A target in a backend's own ids. */
export const LocalTarget = Schema.Struct({
  areas: optional(Schema.Array(LocalId), "Areas, by id."),
  devices: optional(Schema.Array(LocalId), "Devices, by id."),
  entities: optional(Schema.Array(LocalId), "Entities, by id."),
});

export type LocalTarget = typeof LocalTarget.Type;

const backendTarget = optional(
  LocalTarget,
  "What it acts on, by the backend's ids."
);

const make = (backend: string) => {
  const id = (operation: Operation) => `${backend}::home::${operation}`;
  // Every operation answers the layer alone (`fromLayer`).
  const shared = {
    callerBound: true,
    error: ProviderFailure,
    internal: true,
  } as const;
  return {
    act: defineFunction({
      ...shared,
      description: `Runs an action on ${backend}. The home layer calls it after judging the call.`,
      id: id("act"),
      input: takesOnly(
        Schema.Struct({
          action: ActionId,
          data: optional(
            Schema.Record(Schema.String, Schema.Json),
            "What the action takes."
          ),
          response: optional(Schema.Boolean, "Ask for the action's answer."),
          target: backendTarget,
        })
      ),
      // It acts only for the worker smart-home (`fromLayer()` in smart-home/backend refuses every other
      // caller first), after home judged the call everyday or a person approved it through
      // smart-home::actions::call-sensitive, which asks for the same mark.
      approvedBy: "smart-home::actions::call-sensitive",
      onBehalf: "acts_physically",
      output: Schema.Struct({ response: Schema.NullOr(Schema.Json) }),
    }),
    actions: defineFunction({
      ...shared,
      description: `The actions ${backend} offers, with the data each takes.`,
      id: id("actions::list"),
      input: Schema.Struct({
        kind: optional(Kind, "Only this kind's actions."),
        ...paging,
      }),
      output: Schema.Struct({
        actions: Schema.Array(
          Schema.Struct({
            action: ActionId,
            fields: Schema.Array(ActionField),
            kinds: Schema.Array(Kind),
            returnsResponse: Schema.Boolean,
          })
        ),
        next_cursor: NextCursor,
      }),
      readOnly: true,
    }),
    areas: defineFunction({
      ...shared,
      description: `The floors and areas ${backend} knows.`,
      id: id("areas::list"),
      input: Schema.Struct({ ...paging }),
      output: Schema.Struct({
        areas: Schema.Array(Area),
        floors: Schema.Array(Floor).annotate({
          description: "Every floor, on the first page only.",
        }),
        next_cursor: NextCursor,
      }),
      readOnly: true,
    }),
    browse: defineFunction({
      ...shared,
      description: `Browses what a ${backend} player can play, a level at a time.`,
      id: id("media::browse"),
      input: Schema.Struct({
        id: optional(Schema.String, "A child's id from an earlier browse."),
        player: LocalId,
        type: optional(
          Schema.String,
          "The child's type from an earlier browse."
        ),
        ...paging,
      }),
      output: Schema.Struct({
        children: Schema.Array(Found),
        next_cursor: NextCursor,
        title: Schema.String,
      }),
      readOnly: true,
    }),
    devices: defineFunction({
      ...shared,
      description: `The devices ${backend} knows, a page at a time.`,
      id: id("devices::list"),
      input: Schema.Struct({ ...paging }),
      output: Schema.Struct({
        devices: Schema.Array(Device),
        next_cursor: NextCursor,
      }),
      readOnly: true,
    }),
    history: defineFunction({
      ...shared,
      description: `How entities' states changed on ${backend} over a window, oldest first.`,
      id: id("history"),
      input: Schema.Struct({
        attributes: optional(
          Schema.Boolean,
          "Include attributes with each change."
        ),
        entities: Schema.Array(LocalId).check(Schema.isMinLength(1)),
        from: Schema.String,
        to: optional(Schema.String, "End; now unless given."),
        ...paging,
      }),
      output: Schema.Struct({
        entities: Schema.Array(
          Schema.Struct({
            changes: Schema.Array(HistoryPoint),
            entity: LocalId,
          })
        ),
        next_cursor: NextCursor,
      }),
      readOnly: true,
    }),
    image: defineFunction({
      ...shared,
      description: `Takes calls from the home layer alone (start with fromLayer(), as act and reach do) and puts the current picture of a ${backend} camera or image entity at the signed address the layer gives for its type, with an HTTP PUT: the picture never crosses the engine.`,
      id: id("image"),
      input: takesOnly(
        Schema.Struct({
          entity: LocalId,
          upload: Schema.Struct({
            gif: Schema.String,
            jpeg: Schema.String,
            png: Schema.String,
            webp: Schema.String,
          }).annotate({
            description:
              "Where to PUT the picture: one signed address of iii's storage worker per image type, each signed for that Content-Type. Put it at the one for its type (image/jpg is image/jpeg), with that Content-Type; refuse a picture of any other type.",
          }),
        })
      ),
      output: Schema.Struct({
        mimeType: Schema.String,
        size: Schema.Int.annotate({ description: "Bytes put." }),
      }),
      // A write: it PUTs the picture to the address it is given. That address is the layer's own
      // storage, signed by home for this picture, and fromLayer() refuses every other caller, so
      // the picture reaches the person's own bucket and nobody else.
      onBehalf: "nobody_else",
    }),
    info: defineFunction({
      ...shared,
      description: `Whether ${backend} is connected, and the version of the home contract it serves.`,
      id: id("info"),
      input: Schema.Struct({}),
      output: Schema.Struct({
        connected: Schema.Boolean,
        contract: Schema.Int.annotate({
          description: "The version of the home provider contract it serves.",
        }),
        entities: Schema.Int,
        reason: Schema.NullOr(Schema.String),
        version: Schema.NullOr(Schema.String).annotate({
          description: "The version of what it connects to.",
        }),
      }),
      readOnly: true,
    }),
    reach: defineFunction({
      ...shared,
      description: `Everything an action on a target reaches on ${backend}, with the facts the layer judges it by.`,
      id: id("reach"),
      input: Schema.Struct({ action: ActionId, target: backendTarget }),
      output: Schema.Struct({
        entities: Schema.Array(Reached),
        nobodyHome: Schema.Boolean.annotate({
          description:
            "Whether nobody is home, as far as the backend knows; true when unknown.",
        }),
      }),
      readOnly: true,
    }),
    search: defineFunction({
      ...shared,
      description: `Searches what ${backend}'s players can play.`,
      id: id("media::search"),
      input: Schema.Struct({
        ...paging,
        player: optional(LocalId, "Search what this player can play."),
        query: Schema.NonEmptyString,
        type: optional(
          Schema.String,
          "Only this kind: track, album, artist, playlist, radio, podcast, audiobook."
        ),
      }),
      output: Schema.Struct({
        next_cursor: NextCursor,
        results: Schema.Array(Found),
      }),
      readOnly: true,
    }),
    states: defineFunction({
      ...shared,
      description: `Current states on ${backend}, every entity or the ones named, a page at a time.`,
      id: id("states::list"),
      input: Schema.Struct({
        entities: optional(Schema.Array(LocalId), "Only these entities."),
        ...paging,
      }),
      output: Schema.Struct({
        next_cursor: NextCursor,
        states: Schema.Array(State),
      }),
      readOnly: true,
    }),
  };
};

export type ProviderContracts = ReturnType<typeof make>;

const made = new Map<string, ProviderContracts>();

/** The contracts a backend serves, by its name; the same objects for the same name. */
export const providerContracts = (backend: string): ProviderContracts => {
  const known = made.get(backend);
  if (known !== undefined) {
    return known;
  }
  const fresh = make(backend);
  made.set(backend, fresh);
  return fresh;
};

/** What a backend reports when states change: its own ids; the layer raises smart-home::on-change. */
export const reportChanges = defineFunction({
  callerBound: true,
  description:
    "Takes the state changes a backend saw and raises smart-home::on-change for each worth raising. Backends call it; the backend is the calling worker, as the engine names it.",
  guard: {
    unguarded:
      "Raises events from what a backend saw; changes nothing in the home.",
  },
  id: "smart-home::changes::report",
  input: Schema.Struct({
    changes: Schema.Array(Change).check(Schema.isMaxLength(1000)),
  }),
  error: Refused,
  internal: true,
  // A backend reporting its own changes; the layer raises them as its own event.
  onBehalf: "nobody_else",
  output: Schema.Struct({ raised: Schema.Int }),
});
