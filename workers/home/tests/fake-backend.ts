// A backend that keeps a small flat in memory and serves every provider operation, for the
// layer's tests: what it is asked, what it runs, and what it reports.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { fromLayer } from "../src/backend.ts";
import {
  BackendFailed,
  NotFound,
  Refused,
  Unavailable,
} from "../src/contracts/errors.ts";
import { CONTRACT, providerContracts } from "../src/contracts/provider.ts";
import type { Reached } from "../src/contracts/provider.ts";
import type { Change, State } from "../src/contracts/shapes.ts";
import { textsOf } from "../src/model.ts";
import { HomeTestStorage } from "../src/testing.ts";

const at = "2026-01-01T07:00:00+00:00";

const state = (
  entity: string,
  value: string,
  extra: Partial<State> = {}
): State => ({
  area: null,
  attributes: {},
  changedAt: at,
  device: null,
  deviceClass: null,
  entity,
  key: null,
  kind: entity.slice(0, entity.indexOf(".")),
  name: entity,
  platform: null,
  state: value,
  unit: null,
  updatedAt: at,
  ...extra,
});

export interface Flat {
  states: State[];
  /** Facts for reach beyond what the state says, by entity. */
  facts: Map<string, Partial<Reached>>;
  /** Entities each group or scene stands for. */
  members: Map<string, string[]>;
  nobodyHome: boolean;
  contract: number;
  connected: boolean;
  /** A backend whose reach reports nothing, nor any fact. */
  silent: boolean;
}

export const flatOf = (): Flat => ({
  connected: true,
  contract: CONTRACT,
  facts: new Map([
    ["switch.gate_relay", { hidden: true }],
    ["script.open_gate", { opaque: true }],
    ["automation.morning", { opaque: true }],
    ["switch.oven_power", { deviceName: "Kitchen Oven" }],
    // A light that is a garage opener's relay, by its device's name.
    ["light.opener", { deviceName: "Garage door opener" }],
    // "Switch as X": a light in front of a switch on the same device.
    [
      "light.porch",
      {
        siblings: [
          { deviceClass: null, entity: "switch.porch_relay", kind: "switch" },
        ],
      },
    ],
    // A lock its backend reports as a light.
    ["lock.side_door", { kind: "light" }],
    [
      "switch.channel",
      { siblings: [{ deviceClass: null, entity: "lock.door", kind: "lock" }] },
    ],
    [
      "switch.relay_7",
      {
        siblings: [
          {
            deviceClass: "garage_door",
            entity: "binary_sensor.relay_7_contact",
            kind: "binary_sensor",
          },
        ],
      },
    ],
    // A home in °F, and a heater whose backend cannot tell its unit.
    ["climate.attic", { unit: "°F" }],
    ["climate.bare", { unit: null }],
  ]),
  members: new Map([
    ["scene.leaving", ["light.ceiling", "lock.front_door"]],
    ["scene.cosy", ["light.ceiling", "climate.living"]],
  ]),
  nobodyHome: false,
  silent: false,
  states: [
    state("light.ceiling", "off", {
      area: "living_room",
      name: "Ceiling light",
    }),
    state("light.desk", "on", {
      area: "office",
      attributes: { brightness: 120 },
    }),
    state("switch.oven_power", "off", { area: "kitchen", device: "dev-oven" }),
    state("switch.gate_relay", "off"),
    state("switch.channel", "off", { device: "dev-lock" }),
    state("lock.front_door", "locked", {
      area: "hallway",
      name: "Front door",
    }),
    state("cover.garage", "closed", { deviceClass: "garage" }),
    state("cover.blind", "open", { area: "living_room" }),
    state("camera.door", "idle"),
    state("scene.leaving", "unknown", {
      attributes: { entity_id: ["light.ceiling", "lock.front_door"] },
    }),
    state("script.open_gate", "off"),
    state("automation.morning", "on", {
      attributes: { current: 0, last_triggered: null },
    }),
    state("vacuum.robot", "docked", {
      area: "living_room",
      attributes: {
        fan_speed: "standard",
        fan_speed_list: ["quiet", "standard"],
        supported_features: 16_384 + 8192,
      },
      device: "dev-robot",
    }),
    state("camera.robot_map", "idle", { device: "dev-robot" }),
    state("media_player.speaker", "playing", {
      area: "living_room",
      attributes: {
        media_title: "A song",
        supported_features: 512 + 1_048_576,
        volume_level: 0.3,
      },
      platform: "speakers",
    }),
    state("sensor.washer_remaining", "42", {
      device: "dev-washer",
      deviceClass: "duration",
      key: "remaining_time",
      unit: "min",
    }),
    state("sensor.washer_program", "Cottons", {
      device: "dev-washer",
      key: "program",
    }),
    state("person.someone", "home"),
    // Who is home, named so a test can look for it in a whole answer: no hex id or time holds
    // "zq".
    state("person.zq", "zqzone", {
      attributes: {
        entity_picture: "/zq/picture.jpg",
        friendly_name: "Zq Person Sentinel",
        latitude: 47.5,
      },
      name: "Zq Person Sentinel",
    }),
    state("device_tracker.zq_phone", "zqzone", {
      area: "hallway",
      attributes: { latitude: 47.5, longitude: 8.5, source_type: "gps" },
      device: "dev-phone",
      name: "Zq Phone Sentinel",
    }),
    state("sensor.phone_battery", "80", {
      area: "hallway",
      device: "dev-phone",
      deviceClass: "battery",
      name: "Phone battery",
      unit: "%",
    }),
    state("climate.living", "heat"),
    state("climate.heatpump", "heat", { name: "HeatPump" }),
    state("climate.attic", "heat"),
    state("climate.bare", "heat"),
    state("water_heater.tank", "eco"),
    state("tts.cloud", "unknown"),
    state("input_boolean.guest_mode", "off"),
    state("text.door_code", "unknown"),
    state("switch.freezer", "on"),
    state("switch.plug_3", "on", { name: "Kühlschrank Keller" }),
    state("switch.sump_pump", "on"),
    state("switch.desk_lamp", "off", { area: "office" }),
    state("switch.plug_a", "off", { name: "Gate" }),
    state("switch.plug_b", "off", { name: "Garage opener" }),
    state("switch.relay_7", "off"),
    state("cover.driveway", "closed", { name: "Einfahrt" }),
    state("cover.living_blind", "closed", { deviceClass: "blind" }),
    state("cover.velux", "closed", { deviceClass: "window" }),
    state("script.goodnight", "off"),
    state("light.opener", "off"),
    state("light.porch", "off", { area: "porch" }),
    state("lock.side_door", "locked"),
    state("remote.tv", "off"),
    state("remote.opener", "off", { name: "Garage opener" }),
    state("scene.cosy", "unknown"),
    state("lawn_mower.lawn", "docked"),
    state("vacuum.upstairs", "docked"),
    state("fan.refusing", "off"),
    state("fan.failing", "off"),
    state("fan.down", "off"),
  ],
});

export interface Fake {
  readonly name: string;
  readonly flat: Flat;
  /** Every act the backend ran: action, target and data. */
  readonly acted: { action: string; target: unknown; data: unknown }[];
  /** Entities reached only by a particular action, beyond the named targets. */
  readonly extraReach: Map<string, string[]>;
  /** Every reach it was asked. */
  readonly reached: { action: string; target: unknown }[];
  /** Every address it was asked to put a picture at. */
  readonly uploads: string[];
  /** What else happens at home while an action runs, by action. */
  readonly during: Map<string, () => void>;
  /** Actions its devices refuse, as a busy one does. */
  readonly refuses: Set<string>;
  /** Whether it answers no state once it has acted, as a backend that went away does. */
  goneAfterActing: boolean;
  imageBytes: Uint8Array;
  imageContentType: string;
  imageReportedMimeType: string;
  imageReportedSize: number;
}

const entitiesOf = (
  home: Flat,
  target:
    | {
        areas?: readonly string[];
        devices?: readonly string[];
        entities?: readonly string[];
      }
    | undefined
) => {
  const found = new Set(target?.entities);
  for (const each of home.states) {
    if (
      (each.area !== null && (target?.areas ?? []).includes(each.area)) ||
      (each.device !== null && (target?.devices ?? []).includes(each.device))
    ) {
      found.add(each.entity);
    }
  }
  return [...found];
};

const kindOf = (id: string) => id.slice(0, id.indexOf("."));

/** The providers of a fake backend, and what it saw. */
export const fakeBackend = (
  name = "fake",
  kept: Flat = flatOf(),
  storage = new HomeTestStorage()
) => {
  const flat = kept;
  const home = providerContracts(name);
  const fake: Fake = {
    acted: [],
    during: new Map(),
    flat,
    goneAfterActing: false,
    imageBytes: new Uint8Array([1, 2, 3, 4]),
    imageContentType: "image/png",
    imageReportedMimeType: "image/png",
    imageReportedSize: 4,
    name,
    extraReach: new Map(),
    reached: [],
    refuses: new Set(),
    uploads: [],
  };
  const live = [
    implement(home.info, () =>
      Effect.succeed({
        connected: flat.connected,
        contract: flat.contract,
        entities: flat.states.length,
        reason: flat.connected ? null : "the fake is down",
        version: "1.0",
      })
    ),
    // Areas in two pages, so the layer must follow the cursor; floors on the first.
    implement(home.areas, ({ cursor }) =>
      Effect.succeed(
        cursor === undefined
          ? {
              areas: [
                {
                  aliases: [],
                  floor: "ground",
                  id: "living_room",
                  name: "Living room",
                },
                {
                  aliases: [],
                  floor: "ground",
                  id: "kitchen",
                  name: "Kitchen",
                },
              ],
              floors: [{ id: "ground", level: 0, name: "Ground floor" }],
              next_cursor: "2",
            }
          : {
              areas: [
                { aliases: [], floor: "ground", id: "office", name: "Office" },
              ],
              floors: [],
              next_cursor: null,
            }
      )
    ),
    implement(home.devices, ({ cursor, limit }) => {
      const all = [
        {
          area: "kitchen",
          entities: ["switch.oven_power"],
          id: "dev-oven",
          manufacturer: "Maker",
          model: "Oven 1",
          name: "Kitchen Oven",
          parent: null,
          via: null,
        },
        {
          area: "living_room",
          entities: ["vacuum.robot", "camera.robot_map"],
          id: "dev-robot",
          manufacturer: "Maker",
          model: "Robot",
          name: "Robot",
          parent: null,
          via: null,
        },
        {
          area: null,
          entities: ["sensor.washer_remaining", "sensor.washer_program"],
          id: "dev-washer",
          manufacturer: "Maker",
          model: "Washer",
          name: "Washer",
          parent: null,
          via: null,
        },
        {
          area: "hallway",
          entities: ["device_tracker.zq_phone", "sensor.phone_battery"],
          id: "dev-phone",
          manufacturer: "Maker",
          model: "Phone",
          name: "Phone",
          parent: null,
          via: null,
        },
      ];
      const start = Number(cursor ?? 0);
      const end = start + (limit ?? 100);
      return Effect.succeed({
        devices: all.slice(start, end),
        next_cursor: end < all.length ? String(end) : null,
      });
    }),
    implement(home.states, ({ cursor, entities, limit }) => {
      if (fake.goneAfterActing && fake.acted.length > 0) {
        return Effect.fail(new Unavailable({ reason: "the fake went away" }));
      }
      const all = flat.states.filter(
        (each) => entities === undefined || entities.includes(each.entity)
      );
      // Small pages, so the layer must read them all.
      const size = Math.min(limit ?? 100, 5);
      const start = Number(cursor ?? 0);
      const end = start + size;
      return Effect.succeed({
        next_cursor: end < all.length ? String(end) : null,
        states: all.slice(start, end),
      });
    }),
    implement(home.actions, () =>
      Effect.succeed({
        actions: [
          {
            action: "light.turn_on",
            fields: [],
            kinds: ["light"],
            returnsResponse: false,
          },
          {
            action: "lock.unlock",
            fields: [],
            kinds: ["lock"],
            returnsResponse: false,
          },
          {
            action: "weather.get_forecasts",
            fields: [],
            kinds: ["weather"],
            returnsResponse: true,
          },
        ],
        next_cursor: null,
      })
    ),
    implement(home.reach, ({ action, target }) =>
      Effect.andThen(
        fromLayer(),
        Effect.suspend(() => {
          fake.reached.push({ action, target });
          if (flat.silent) {
            return Effect.succeed({ entities: [], nobodyHome: false });
          }
          const kind = kindOf(action);
          const named =
            kind === "script" &&
            !["turn_on", "turn_off", "toggle"].includes(action.slice(7))
              ? [action]
              : [];
          const direct = entitiesOf(flat, target).filter(
            (entity) => kind === "homeassistant" || kindOf(entity) === kind
          );
          const all = new Set([
            ...named,
            ...direct,
            ...(fake.extraReach.get(action) ?? []),
          ]);
          for (const entity of direct) {
            const speakers = textsOf(
              flat.states.find((each) => each.entity === entity)?.attributes
                .group_members
            );
            for (const member of [
              ...(flat.members.get(entity) ?? []),
              ...speakers,
            ]) {
              all.add(member);
            }
          }
          return Effect.succeed({
            entities: [...all].map((entity): Reached => {
              const known = flat.states.find((each) => each.entity === entity);
              return {
                deviceClass: known?.deviceClass ?? null,
                area: known?.area ?? null,
                deviceName: null,
                entity,
                hidden: false,
                kind: kindOf(entity),
                name: known?.name ?? null,
                // What the target resolves to; members and a script run by name are judged only.
                targeted: direct.includes(entity),
                opaque: false,
                siblings: [],
                // The fake home measures in °C.
                unit: ["climate", "water_heater"].includes(kindOf(entity))
                  ? "°C"
                  : null,
                ...flat.facts.get(entity),
              };
            }),
            nobodyHome: flat.nobodyHome,
          });
        })
      )
    ),
    implement(home.act, ({ action, data, target }) =>
      Effect.gen(function* run() {
        // Lights that fail as a backend can, each saying a value its reason must keep to itself.
        const named = target?.entities ?? [];
        if (named.includes("fan.refusing")) {
          return yield* new Refused({
            reason: "fan.refusing said secret-4711",
          });
        }
        if (named.includes("fan.failing")) {
          return yield* new BackendFailed({
            backend: name,
            code: "rate_limited",
            reason: "fan.failing said secret-4711",
          });
        }
        if (named.includes("fan.down")) {
          return yield* new Unavailable({
            reason: "fan.down said secret-4711",
          });
        }
        yield* fromLayer();
        if (fake.refuses.has(action)) {
          return yield* new Refused({ reason: "the device is busy" });
        }
        if (action === "nope.nothing") {
          return yield* new NotFound({ id: action, kind: "action" });
        }
        fake.acted.push({ action, data, target });
        fake.during.get(action)?.();
        if (action === "light.turn_on") {
          for (const entity of entitiesOf(flat, target)) {
            const index = flat.states.findIndex(
              (each) => each.entity === entity
            );
            const old = flat.states[index];
            if (old !== undefined) {
              flat.states[index] = { ...old, state: "on" };
            }
          }
        }
        return {
          response:
            action === "weather.get_forecasts" ? { forecast: [] } : null,
        };
      })
    ),
    implement(home.history, ({ cursor, entities }) =>
      Effect.succeed({
        entities: entities
          .slice(Number(cursor ?? 0), Number(cursor ?? 0) + 1)
          .map((entity) => ({
            changes: [{ at: "2026-01-01T07:00:00.000Z", state: "on" }],
            entity,
          })),
        next_cursor:
          Number(cursor ?? 0) + 1 < entities.length
            ? String(Number(cursor ?? 0) + 1)
            : null,
      })
    ),
    implement(home.image, ({ upload }) =>
      Effect.gen(function* storePicture() {
        yield* fromLayer();
        // The address for the picture's type; an odd type takes the JPEG one, as a backend that
        // lied about its type would, and the layer's check after the upload catches it.
        const byType = new Map([
          ["image/png", upload.png],
          ["image/gif", upload.gif],
          ["image/webp", upload.webp],
        ]);
        const url = byType.get(fake.imageContentType) ?? upload.jpeg;
        fake.uploads.push(url);
        const parts = new URL(url).pathname.split("/").filter(Boolean);
        const [bucket] = parts;
        const key = parts.slice(1).join("/");
        if (bucket === undefined || key === "") {
          return yield* Effect.die(
            new Error("The signed upload address was invalid.")
          );
        }
        storage.put(bucket, key, {
          body: fake.imageBytes,
          content_type: fake.imageContentType,
        });
        return {
          mimeType: fake.imageReportedMimeType,
          size: fake.imageReportedSize,
        };
      })
    ),
    implement(home.search, ({ query }) =>
      Effect.succeed({
        results: [
          {
            canPlay: true,
            id: `track:${query}`,
            kind: "track",
            subtitle: null,
            title: query,
            type: "track",
          },
        ],
        next_cursor: null,
      })
    ),
    implement(home.browse, ({ player }) =>
      Effect.succeed({ children: [], next_cursor: null, title: player })
    ),
  ];
  return { fake, live };
};

/** A change as a backend reports it. */
export const changeOf = (
  entity: string,
  previous: string | null,
  next: string,
  attributesOnly = false
): Change => ({
  ...state(entity, next),
  attributesOnly,
  previous,
});
