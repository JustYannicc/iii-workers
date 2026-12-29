import { authGetToken } from "connect/contracts";
// A small Home Assistant behind the Transport seam, reached through a Connector handed its address: the registries and states of a flat, the
// actions it is asked to run, and state changes a test pushes. It answers the WebSocket messages
// the worker sends the way Home Assistant 2026.12 does (checked against a demo instance).
import {
  Cause,
  Deferred,
  Effect,
  Layer,
  Logger,
  Queue,
  Redacted,
  Schema,
} from "effect";
import { constVoid } from "effect/Function";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  CurrentInvocation,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { Unavailable } from "smart-home/errors";
import { LAYER, reportChanges } from "smart-home/provider";
import type { Change } from "smart-home/shapes";

import manifest from "../package.json" with { type: "json" };
import { functions } from "../src/functions.ts";
import { homeAssistantLayer } from "../src/ha/backend.ts";
import { connectAccount, connectorAt } from "../src/ha/connect.ts";
import type {
  RawArea,
  RawDevice,
  RawEntity,
  RawFloor,
  RawState,
} from "../src/ha/raw.ts";
import { decodeMessages, Transport } from "../src/ha/wire.ts";
import type { Message } from "../src/ha/wire.ts";
import { reportStateChanges } from "../src/report.ts";
import { settings } from "../src/settings.ts";

export const TOKEN = "fake-long-lived-token-0123456789";
export const HA_URL = "https://ha.example.org";

const at = "2026-12-11T07:00:00+00:00";
export const state = (
  entity_id: string,
  value: string,
  attributes: Record<string, Schema.Json> = {}
): RawState => ({
  attributes,
  entity_id,
  last_changed: at,
  last_updated: at,
  state: value,
});

interface Home {
  areas: RawArea[];
  devices: RawDevice[];
  entities: RawEntity[];
  floors: RawFloor[];
  states: RawState[];
  /** The unit Home Assistant keeps temperatures in. */
  temperatureUnit: string;
}

export const flat = (): Home => ({
  temperatureUnit: "°C",
  areas: [
    { aliases: [], area_id: "kitchen", floor_id: "ground", name: "Kitchen" },
    {
      aliases: ["lounge"],
      area_id: "living_room",
      floor_id: "ground",
      name: "Living Room",
    },
    { aliases: [], area_id: "bathroom", floor_id: "ground", name: "Bathroom" },
    { aliases: [], area_id: "garage", floor_id: null, name: "Garage" },
  ],
  devices: [
    {
      area_id: "kitchen",
      id: "dev-oven",
      manufacturer: "Acme",
      model: "Oven 3000",
      name: "Oven 3000",
      name_by_user: "Kitchen oven",
    },
    {
      area_id: "bathroom",
      id: "dev-washer",
      manufacturer: "Acme",
      model: "Wash 1",
      name: "Washer",
    },
    {
      area_id: "living_room",
      id: "dev-speaker",
      manufacturer: "Acme",
      model: "Speaker",
      name: "Living room speaker",
    },
    { area_id: null, disabled_by: "user", id: "dev-old", name: "Gone" },
    {
      area_id: "garage",
      id: "dev-relay",
      manufacturer: "Acme",
      name: "Two-channel relay",
    },
    {
      area_id: null,
      id: "dev-relay-ch1",
      name: "Garage door channel",
      parent_device_id: "dev-relay",
    },
  ],
  entities: [
    { area_id: "kitchen", entity_id: "light.ceiling", platform: "acme" },
    { area_id: "living_room", entity_id: "light.lounge", platform: "acme" },
    { device_id: "dev-oven", entity_id: "switch.oven_power", platform: "acme" },
    {
      device_id: "dev-oven",
      entity_id: "light.oven_lamp",
      platform: "acme",
    },
    {
      device_id: "dev-washer",
      entity_id: "sensor.washer_remaining_time",
      platform: "acme",
      translation_key: "remaining_time",
    },
    {
      device_id: "dev-washer",
      entity_id: "sensor.washer_status",
      platform: "acme",
      translation_key: "status",
    },
    {
      device_id: "dev-speaker",
      entity_id: "media_player.living_room",
      platform: "acme",
    },
    {
      area_id: "kitchen",
      entity_id: "media_player.kitchen_ma",
      platform: "music_assistant",
    },
    { entity_id: "camera.hall", platform: "acme" },
    { entity_id: "lock.front_door", platform: "acme_lock" },
    { entity_id: "person.resident", platform: "person" },
    { entity_id: "scene.movie", platform: "homeassistant" },
    { entity_id: "scene.cloud_evening", platform: "acme_cloud" },
    { entity_id: "automation.washer_done", platform: "automation" },
    { entity_id: "script.open_gate", platform: "script" },
    { entity_id: "switch.gate_template", platform: "template" },
    { entity_id: "switch.addon_backup", platform: "hassio" },
    {
      entity_id: "cover.garage",
      original_device_class: "garage",
      platform: "acme",
    },
    { entity_id: "cover.all_covers", platform: "group" },
    {
      device_id: "dev-relay",
      entity_id: "switch.relay_one",
      hidden_by: "integration",
      platform: "acme",
    },
    {
      device_id: "dev-relay-ch1",
      entity_id: "cover.channel_one",
      original_device_class: "garage",
      platform: "acme",
    },
    {
      device_id: "dev-relay-ch1",
      entity_id: "switch.channel_one_relay",
      platform: "acme",
    },
    { disabled_by: "user", entity_id: "light.disabled", platform: "acme" },
  ],
  floors: [{ floor_id: "ground", level: 0, name: "Ground floor" }],
  states: [
    state("light.ceiling", "off", {
      friendly_name: "Ceiling light",
      supported_color_modes: ["brightness"],
    }),
    state("light.lounge", "on", { brightness: 120, friendly_name: "Lounge" }),
    state("switch.oven_power", "off", { friendly_name: "Oven power" }),
    state("light.oven_lamp", "off", { friendly_name: "Oven lamp" }),
    state("sensor.washer_remaining_time", "42", {
      device_class: "duration",
      friendly_name: "Washer remaining time",
      unit_of_measurement: "min",
    }),
    state("sensor.washer_status", "in_use", { friendly_name: "Washer status" }),
    state("media_player.living_room", "playing", {
      entity_picture: "/api/media_player_proxy/x?token=player-token",
      friendly_name: "Living Room",
      media_content_id:
        "https://ha.example.org/api/hls/stream-token/master.m3u8",
      supported_features: 512 + 4_194_304,
    }),
    state("media_player.kitchen_ma", "idle", {
      friendly_name: "Kitchen",
      supported_features: 512,
    }),
    state("camera.hall", "idle", {
      access_token: "cam-token",
      entity_picture: "/api/camera_proxy/camera.hall?token=cam-token",
      friendly_name: "Hall",
      nested: { still: "/api/x.jpg?authSig=sig-token&size=1" },
    }),
    state("lock.front_door", "locked", { friendly_name: "Front door" }),
    state("person.resident", "home", { friendly_name: "Resident" }),
    state("scene.movie", "unknown", {
      entity_id: ["light.lounge"],
      friendly_name: "Movie",
    }),
    state("scene.cloud_evening", "unknown", { friendly_name: "Evening" }),
    state("automation.washer_done", "on", { friendly_name: "Washer done" }),
    state("script.open_gate", "off", { friendly_name: "Open gate" }),
    state("switch.gate_template", "off", { friendly_name: "Gate" }),
    state("switch.addon_backup", "on", { friendly_name: "Backup add-on" }),
    state("cover.garage", "closed", {
      device_class: "garage",
      friendly_name: "Garage",
    }),
    state("cover.all_covers", "closed", {
      entity_id: ["cover.garage"],
      friendly_name: "All covers",
    }),
    state("switch.relay_one", "off", { friendly_name: "Relay" }),
    state("cover.channel_one", "closed", {
      device_class: "garage",
      friendly_name: "Channel one",
    }),
    state("switch.channel_one_relay", "off", {
      friendly_name: "Channel relay",
    }),
    // An old-style group: a state, no registry entry.
    state("group.outside", "off", {
      entity_id: ["cover.channel_one", "light.lounge"],
      friendly_name: "Outside",
    }),
  ],
});

/** The target of a message, each kind of id as a list of strings. */
interface TargetIds {
  area_id: string[];
  device_id: string[];
  entity_id: string[];
}

const strings = (value: Schema.Json | undefined) =>
  Schema.is(Schema.Array(Schema.Json))(value)
    ? value.filter((id) => Schema.is(Schema.String)(id))
    : [];

const targetOf = (message: Message): TargetIds => {
  const target = Schema.is(Schema.JsonObject)(message.target)
    ? message.target
    : {};
  return {
    area_id: strings(target.area_id),
    device_id: strings(target.device_id),
    entity_id: strings(target.entity_id),
  };
};

/** What Home Assistant's extract_from_target answers: devices with their children, areas with
 * their devices' (a child inheriting its parent's), old-style groups expanded. */
const referenced = (home: Home, target: TargetIds) => {
  const { devices } = home;
  const areaOf = (id: string | null | undefined): string | null => {
    const device = devices.find((d) => d.id === id);
    if (device === undefined) {
      return null;
    }
    return device.area_id ?? areaOf(device.parent_device_id);
  };
  const withChildren = (ids: readonly string[]): string[] => {
    const children = devices
      .filter(
        (d) =>
          d.parent_device_id !== undefined &&
          d.parent_device_id !== null &&
          ids.includes(d.parent_device_id) &&
          !ids.includes(d.id)
      )
      .map((d) => d.id);
    return children.length === 0
      ? [...ids]
      : withChildren([...ids, ...children]);
  };
  const deviceIds = withChildren(target.device_id ?? []);
  const areas = target.area_id ?? [];
  const found = new Set<string>();
  for (const entity of home.entities) {
    const area = entity.area_id ?? areaOf(entity.device_id);
    if (
      (entity.device_id !== undefined &&
        entity.device_id !== null &&
        deviceIds.includes(entity.device_id)) ||
      (area !== null && areas.includes(area))
    ) {
      found.add(entity.entity_id);
    }
  }
  for (const entity of target.entity_id ?? []) {
    const members = home.states.find((s) => s.entity_id === entity)?.attributes
      .entity_id;
    if (
      entity.startsWith("group.") &&
      Schema.is(Schema.Array(Schema.Json))(members)
    ) {
      for (const member of members) {
        if (Schema.is(Schema.String)(member)) {
          found.add(member);
        }
      }
    } else {
      found.add(entity);
    }
  }
  return [...found];
};

/** An error as Home Assistant's WebSocket API answers one. */
export interface HaErrorAnswer {
  readonly code: string;
  readonly message: string;
  readonly translation_key?: string;
}

export interface FakeHa {
  readonly home: Home;
  /** Every message the worker sent, the handshake aside. */
  readonly sent: Message[];
  /** Answers for action calls by domain.service, and for browse_media by its type; default is a
   * success with no response. */
  readonly responses: Map<string, Schema.Json>;
  /** What opening a connection waits for first; nothing unless a test holds it. */
  opening: Effect.Effect<void>;
  /** Actions during which the connection drops: sent, and never answered. */
  readonly dropsDuring: Set<string>;
  /** Errors Home Assistant answers action calls with, by domain.service. */
  readonly errors: Map<string, HaErrorAnswer>;
  /** Every path fetched over HTTP. */
  readonly fetched: string[];
  /** Tokens and addresses the worker signed in with. */
  readonly tokens: string[];
  readonly urls: string[];
  /** Every provider the worker asked Connect's auth::get_token for. */
  readonly asked: string[];
  /** Pushes a state change, as Home Assistant's state_changed event. */
  change: (
    entity: string,
    next: string,
    attributes?: Record<string, Schema.Json>
  ) => void;
  /** Sends raw WebSocket data through the same JSON decoder as the real transport. */
  rawMessage: (raw: string) => void;
  /** Sends an invalid state_changed event through the connection. */
  badChange: () => void;
  /** Pushes a burst of state changes through the connection. */
  burst: (count: number) => void;
  /** Closes the open connection, as when Home Assistant restarts. */
  drop: () => void;
  connections: number;
}

const BROWSE = {
  children: [
    {
      can_play: false,
      media_class: "directory",
      media_content_id: "library://playlists",
      media_content_type: "playlists",
      title: "Playlists",
    },
    { can_play: true, title: "No id, left out" },
  ],
  title: "Library",
};

const jsonValue = Schema.decodeUnknownSync(Schema.Json);
const jsonMessage = Schema.decodeUnknownSync(Schema.JsonObject);

const jsonText = (value: Schema.Json | undefined): string => {
  if (Schema.is(Schema.String)(value)) {
    return value;
  }
  if (value === undefined) {
    return "undefined";
  }
  return JSON.stringify(value) ?? "undefined";
};

const HISTORY = new Map<string, Schema.Json>([
  [
    "camera.hall",
    jsonValue([
      {
        a: {
          access_token: "old-cam-token",
          entity_picture: "/api/camera_proxy/camera.hall?token=old-cam-token",
          friendly_name: "Hall",
        },
        lu: 1_796_972_400,
        s: "idle",
      },
    ]),
  ],
  [
    "sensor.washer_status",
    jsonValue([
      { lu: 1_796_972_400, s: "running" },
      { lc: 1_796_976_000, lu: 1_796_976_000, s: "finished" },
    ]),
  ],
]);

const SERVICES = {
  light: {
    turn_on: {
      fields: {
        advanced: { fields: { flash: { description: "Flash it." } } },
        brightness_pct: { example: 40, required: false },
      },
      target: { entity: [{ domain: ["light"] }] },
    },
  },
  lock: {
    unlock: { fields: {}, target: { entity: [{ domain: ["lock"] }] } },
  },
  media_player: {
    search_media: {
      fields: { search_query: { required: true } },
      response: { optional: false },
      target: { entity: [{ domain: ["media_player"] }] },
    },
  },
};

const fakeTransport = (fake: FakeHa) =>
  Layer.succeed(Transport)({
    open: (endpoint, _timeout, onUnreadableMessage) =>
      Effect.gen(function* open() {
        fake.tokens.push(Redacted.value(endpoint.token));
        fake.urls.push(Redacted.value(endpoint.url));
        fake.connections += 1;
        yield* fake.opening;
        const incoming = yield* Queue.unbounded<Message, Unavailable>();
        const subscriptions = new Map<number, string>();
        const answer = (
          id: number,
          result: Schema.Json,
          error?: HaErrorAnswer
        ) =>
          Queue.offerUnsafe(
            incoming,
            jsonMessage({
              id,
              type: "result",
              ...(error === undefined
                ? { result, success: true }
                : { error, success: false }),
            })
          );
        fake.change = (entity, next, attributes) => {
          const index = fake.home.states.findIndex(
            (s) => s.entity_id === entity
          );
          const old = index === -1 ? null : fake.home.states[index];
          const fresh = state(entity, next, {
            ...old?.attributes,
            ...attributes,
          });
          if (index === -1) {
            fake.home.states.push(fresh);
          } else {
            fake.home.states[index] = fresh;
          }
          for (const [id, type] of subscriptions) {
            if (type === "state_changed") {
              Queue.offerUnsafe(
                incoming,
                jsonMessage({
                  event: {
                    data: {
                      entity_id: entity,
                      new_state: fresh,
                      old_state: old,
                    },
                  },
                  id,
                  type: "event",
                })
              );
            }
          }
        };
        fake.rawMessage = (raw) => {
          const decoded = decodeMessages(raw);
          for (let index = 0; index < decoded.droppedUnreadable; index += 1) {
            onUnreadableMessage();
          }
          for (const message of decoded.messages) {
            Queue.offerUnsafe(incoming, message);
          }
        };
        fake.badChange = () => {
          for (const [id, type] of subscriptions) {
            if (type === "state_changed") {
              Queue.offerUnsafe(
                incoming,
                jsonMessage({ event: { data: {} }, id, type: "event" })
              );
            }
          }
        };
        fake.burst = (count) => {
          for (let index = 0; index < count; index += 1) {
            fake.change("sensor.washer_status", `state-${index}`);
          }
        };
        fake.drop = () => {
          Queue.failCauseUnsafe(
            incoming,
            Cause.fail(
              new Unavailable({ reason: "the connection closed (1006)" })
            )
          );
        };
        // What the registries answer: lists the fake holds as they are.
        const lists: ReadonlyMap<string, () => Schema.Json> = new Map([
          ["config/area_registry/list", () => jsonValue(fake.home.areas)],
          ["config/device_registry/list", () => jsonValue(fake.home.devices)],
          ["config/entity_registry/list", () => jsonValue(fake.home.entities)],
          ["config/floor_registry/list", () => jsonValue(fake.home.floors)],
          [
            "get_config",
            () =>
              jsonValue({
                unit_system: { temperature: fake.home.temperatureUnit },
              }),
          ],
          ["get_services", () => jsonValue(SERVICES)],
          ["get_states", () => jsonValue(fake.home.states)],
        ]);
        const callService = (message: Message) => {
          const id = Schema.is(Schema.Finite)(message.id) ? message.id : -1;
          const action = `${jsonText(message.domain)}.${jsonText(message.service)}`;
          if (fake.dropsDuring.has(action)) {
            fake.drop();
            return;
          }
          const failing = fake.errors.get(action);
          if (failing !== undefined) {
            return answer(id, null, failing);
          }
          if (action === "nope.nothing") {
            return answer(id, null, {
              code: "not_found",
              message: "Action nope.nothing not found.",
            });
          }
          const { service_data: data } = message;
          const brightness = Schema.is(Schema.JsonObject)(data)
            ? data.brightness_pct
            : undefined;
          if (
            action === "light.turn_on" &&
            brightness !== undefined &&
            Number(brightness) > 100
          ) {
            return answer(id, null, {
              code: "invalid_format",
              message: "brightness_pct must be at most 100",
            });
          }
          for (const entity of targetOf(message).entity_id ?? []) {
            if (action === "light.turn_on") {
              fake.change(entity, "on");
            }
          }
          return answer(
            id,
            jsonValue({
              context: { id: "c" },
              response: fake.responses.get(action) ?? null,
            })
          );
        };
        const handle = (message: Message) => {
          fake.sent.push(message);
          const id = Schema.is(Schema.Finite)(message.id) ? message.id : -1;
          const { type } = message;
          const name = Schema.is(Schema.String)(type) ? type : jsonText(type);
          const list = lists.get(name);
          if (list !== undefined) {
            return answer(id, list());
          }
          switch (name) {
            case "extract_from_target": {
              return answer(
                id,
                jsonValue({
                  referenced_entities: referenced(fake.home, targetOf(message)),
                })
              );
            }
            case "ping": {
              return Queue.offerUnsafe(
                incoming,
                jsonMessage({ id, type: "pong" })
              );
            }
            case "subscribe_events": {
              subscriptions.set(id, jsonText(message.event_type));
              return answer(id, null);
            }
            case "config_entries/get": {
              return answer(
                id,
                message.domain === "music_assistant" &&
                  fake.responses.has("music_assistant.search")
                  ? jsonValue([{ entry_id: "ma-entry" }])
                  : jsonValue([])
              );
            }
            case "history/history_during_period": {
              const asked = Schema.is(Schema.Array(Schema.Json))(
                message.entity_ids
              )
                ? message.entity_ids.filter((entity) =>
                    Schema.is(Schema.String)(entity)
                  )
                : [];
              return answer(
                id,
                jsonValue(
                  Object.fromEntries(
                    asked.flatMap((entity) => {
                      const history = HISTORY.get(entity);
                      return history === undefined ? [] : [[entity, history]];
                    })
                  )
                )
              );
            }
            case "media_player/browse_media": {
              return answer(
                id,
                fake.responses.get("media_player/browse_media") ??
                  jsonValue(BROWSE)
              );
            }
            case "call_service": {
              return callService(message);
            }
            default: {
              return answer(id, null, {
                code: "unknown_command",
                message: `Unknown command ${name}`,
              });
            }
          }
        };
        return {
          fetch: (path: string) =>
            Effect.sync(() => {
              fake.fetched.push(path);
              return path === "/api/camera_proxy/camera.hall"
                ? {
                    bytes: new Uint8Array([137, 80, 78, 71]),
                    mimeType: "image/png",
                    status: 200,
                  }
                : {
                    bytes: new Uint8Array(),
                    mimeType: "text/plain",
                    status: 404,
                  };
            }),
          wire: {
            incoming,
            send: (message: Message) => Effect.sync(() => handle(message)),
            version: "2026.12.2",
          },
        };
      }),
  });

export const newFake = (): FakeHa => ({
  badChange: constVoid,
  burst: constVoid,
  change: constVoid,
  connections: 0,
  drop: constVoid,
  dropsDuring: new Set(),
  errors: new Map(),
  fetched: [],
  home: flat(),
  opening: Effect.void,
  rawMessage: constVoid,
  responses: new Map<string, Schema.Json>(),
  sent: [],
  tokens: [],
  urls: [],
  asked: [],
});

/**
 * The backend against the fake: Home Assistant's connection through a Connector handed the
 * fake's address and token, and its state changes reported to smart-home::changes::report, which the
 * caller serves.
 */
export const backendLayer = (
  fake: FakeHa,
  options: {
    timeoutSeconds?: number;
    noAccount?: boolean;
    fromConnect?: boolean;
    account?: { linked: boolean };
    buffer?: number;
  } = {}
) => {
  const current = settings.of({ timeoutSeconds: options.timeoutSeconds ?? 2 });
  // As the worker runs, asking Connect (run's stand-in answers), or handed the fake's address.
  const connector =
    options.noAccount === true ||
    options.fromConnect === true ||
    options.account !== undefined
      ? connectAccount.pipe(Layer.provide(fakeTransport(fake)))
      : connectorAt({
          token: Redacted.make(TOKEN),
          url: Redacted.make(HA_URL),
        }).pipe(Layer.provide(fakeTransport(fake)));
  const ha = homeAssistantLayer(
    options.buffer === undefined ? {} : { buffer: options.buffer }
  ).pipe(Layer.provide(connector), Layer.provide(current));
  return reportStateChanges.pipe(Layer.provideMerge(ha));
};

/** Runs `effect` as if from inside an invocation, so what it calls names the test worker. */
const fromInside = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: undefined,
    functionId: "test::inside",
    invocationId: "test-inside",
    within: undefined,
  });

/** The worker on a test engine, against the fake, with a stand-in home layer taking reports. */
export const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    /** How many changes the backend buffers before it drops the oldest. */
    buffer?: number;
    fake?: FakeHa;
    /**
     * The worker the calls come from: the home layer unless given; null for a call from no
     * invocation at all.
     */
    caller?: string | null;
    /** The worker's own connector, and Connect answers it no account: every call fails. */
    noAccount?: boolean;
    /** The worker's own connector, and Connect answers it the fake's address and token. */
    fromConnect?: boolean;
    /** The worker's own connector, and Connect answers the account once `linked` turns true. */
    account?: { linked: boolean };
    timeoutSeconds?: number;
    /** Every batch smart-home::changes::report received. */
    reported?: Change[][];
    /** Every warning the worker logs, collected here. */
    warnings?: string[];
    /** How many reports fail before the stand-in takes them. */
    failReports?: number;
    /** Holds reports until the test releases them. */
    reportGate?: {
      entered: Deferred.Deferred<undefined>;
      resume: Deferred.Deferred<undefined>;
    };
  } = {}
) => {
  const fake = options.fake ?? newFake();
  const caller = options.caller === undefined ? LAYER : options.caller;
  const events: WideEvent[] = [];
  const reported = options.reported ?? [];
  let failing = options.failReports ?? 0;
  const layer = serve(
    implement(reportChanges, ({ changes }) =>
      Effect.sync(() => {
        reported.push([...changes]);
        return { raised: changes.length };
      })
    ),
    // Connect's owner read, as it answers the service's own worker: the account's origin and key.
    implement(authGetToken, ({ provider }) =>
      Effect.sync(() => {
        fake.asked.push(provider);
        return options.fromConnect === true || options.account?.linked === true
          ? {
              api_key: TOKEN,
              origin: HA_URL,
              type: "api_key" as const,
              username: "Home",
            }
          : null;
      })
    )
  );
  const worker = functions.pipe(
    Layer.provide(backendLayer(fake, options)),
    Layer.provideMerge(layer),
    Layer.provideMerge(
      testLayer({
        intercept: (sent, proceed) => {
          const { reportGate } = options;
          if (
            sent.functionId === reportChanges.id &&
            reportGate !== undefined
          ) {
            return Effect.gen(function* holdReport() {
              yield* Deferred.succeed(reportGate.entered, undefined);
              yield* Deferred.await(reportGate.resume);
              return yield* proceed;
            });
          }
          if (sent.functionId === reportChanges.id && failing > 0) {
            failing -= 1;
            return Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: sent.functionId,
                message: "the home layer did not answer",
              })
            );
          }
          return proceed;
        },
        // The test worker stands in for the caller; the backend's own name otherwise.
        name: caller ?? manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  // The warnings the worker logs, when the test reads them, beside the loggers already there.
  const { warnings } = options;
  const logged =
    warnings === undefined
      ? worker
      : worker.pipe(
          Layer.provide(
            Logger.layer(
              [
                Logger.make(({ logLevel, message }) => {
                  if (logLevel === "Warn") {
                    warnings.push(
                      Array.isArray(message)
                        ? message.join(" ")
                        : String(message)
                    );
                  }
                }),
              ],
              { mergeWithExisting: true }
            )
          )
        );
  const result = await Effect.runPromise(
    Effect.result(caller === null ? effect : fromInside(effect)).pipe(
      Effect.provide(logged)
    )
  );
  return { events, fake, reported, result };
};
