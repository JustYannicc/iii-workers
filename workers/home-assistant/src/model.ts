// From Home Assistant's registries and states to the home layer's shapes, ids left as Home
// Assistant writes them. Pure: no connection, no Effect.
import { Schema } from "effect";
import type {
  Area,
  Change,
  Device,
  Floor,
  State,
  Target,
} from "smart-home/shapes";

import type { Registry } from "./ha/backend.ts";
import type { RawState, RawStateChanged } from "./ha/raw.ts";

export const domainOf = (entity: string) =>
  entity.slice(0, Math.max(entity.indexOf("."), 0));

// Attributes that carry a short-lived access token in their value: never handed on.
const WITHHELD = new Set([
  "entity_picture",
  "entity_picture_local",
  "access_token",
]);
// Where a credential sits inside a URL: a token, key, password or signature in the query (Home
// Assistant's own `token=` and `authSig=`, and whatever an integration's message quotes), and a
// stream's token in an HLS path.
const TOKEN_IN_QUERY =
  /(?<key>[?&](?:[a-z_]*token|authsig|api_?key|key|password|passwd|secret|sig|signature|auth)=)[^&\s"]*/giu;
const TOKEN_IN_PATH = /(?<key>\/api\/hls\/)[^/\s"]+/giu;
// A user and password written into an address, before its host.
const CREDENTIALS_IN_URL = /(?<key>\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"]+@/giu;

/** A text with every credential in it replaced. */
export const scrub = (text: string) =>
  text
    .replaceAll(TOKEN_IN_QUERY, "$<key>[withheld]")
    .replaceAll(TOKEN_IN_PATH, "$<key>[withheld]")
    .replaceAll(CREDENTIALS_IN_URL, "$<key>[withheld]@");

/** A value with no credential, under any name, inside any URL, at any depth. */
export const scrubJson = (value: Schema.Json): Schema.Json => {
  if (Schema.is(Schema.String)(value)) {
    return scrub(value);
  }
  if (value === null) {
    return value;
  }
  if (Schema.is(Schema.Array(Schema.Json))(value)) {
    return value.map(scrubJson);
  }
  if (Schema.is(Schema.JsonObject)(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !WITHHELD.has(key))
        .map(([key, inner]) => [key, scrubJson(inner)])
    );
  }
  return value;
};

/** Attributes as they may be handed on: scrubbed as scrubJson does. */
export const safeAttributes = (
  attributes: Readonly<Record<string, Schema.Json>>
): Record<string, Schema.Json> =>
  Object.fromEntries(
    Object.entries(attributes)
      .filter(([key]) => !WITHHELD.has(key))
      .map(([key, value]) => [key, scrubJson(value)])
  );

/** A list as it is, nothing for undefined, and any other one value as a list of it. */
export const listOf = (
  value: Schema.Json | undefined
): readonly Schema.Json[] => {
  if (Schema.is(Schema.Array(Schema.Json))(value)) {
    return value;
  }
  return value === undefined ? [] : [value];
};

export const text = (value: Schema.Json | undefined): string | null =>
  Schema.is(Schema.String)(value) ? value : null;

export const floorsOf = (registry: Registry): Floor[] =>
  registry.floors.map((floor) => ({
    id: floor.floor_id,
    level:
      floor.level === undefined || floor.level === null
        ? null
        : Math.round(floor.level),
    name: floor.name,
  }));

export const areasOf = (registry: Registry): Area[] =>
  registry.areas.map((area) => ({
    aliases: [...(area.aliases ?? [])],
    floor: area.floor_id ?? null,
    id: area.area_id,
    name: area.name,
  }));

/** A device's area, or, for a child device without one, its parent's (as Home Assistant does). */
export const deviceArea = (
  registry: Registry,
  deviceId: string | null | undefined
): string | null => {
  const seen = new Set<string>();
  let current = deviceId;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    const device = registry.devicesById.get(current);
    if (device?.area_id !== undefined && device.area_id !== null) {
      return device.area_id;
    }
    current = device?.parent_device_id;
  }
  return null;
};

export const devicesOf = (registry: Registry): Device[] => {
  const entitiesByDevice = new Map<string, string[]>();
  for (const entity of registry.entities.values()) {
    if (
      entity.device_id !== undefined &&
      entity.device_id !== null &&
      entity.device_id !== ""
    ) {
      const list = entitiesByDevice.get(entity.device_id) ?? [];
      list.push(entity.entity_id);
      entitiesByDevice.set(entity.device_id, list);
    }
  }
  return registry.devices.map((device) => ({
    area: deviceArea(registry, device.id),
    entities: (entitiesByDevice.get(device.id) ?? []).toSorted(),
    id: device.id,
    manufacturer: device.manufacturer ?? null,
    model: device.model ?? null,
    name: device.name_by_user ?? device.name ?? device.id,
    parent: device.parent_device_id ?? null,
    via: device.via_device_id ?? null,
  }));
};

export const stateOf = (registry: Registry, raw: RawState): State => {
  const entity = registry.entities.get(raw.entity_id);
  return {
    area: entity?.area_id ?? deviceArea(registry, entity?.device_id),
    attributes: safeAttributes(raw.attributes),
    changedAt: raw.last_changed,
    device: entity?.device_id ?? null,
    deviceClass:
      text(raw.attributes.device_class) ??
      entity?.device_class ??
      entity?.original_device_class ??
      null,
    entity: raw.entity_id,
    key: entity?.translation_key ?? null,
    kind: domainOf(raw.entity_id),
    name: text(raw.attributes.friendly_name) ?? entity?.name ?? raw.entity_id,
    platform: entity?.platform ?? null,
    state: raw.state,
    unit: text(raw.attributes.unit_of_measurement),
    updatedAt: raw.last_updated,
  };
};

/** A state change in the layer's shape; null for an entity removed, which has no state. */
export const changeOf = (
  registry: Registry,
  event: RawStateChanged
): Change | null => {
  const { new_state: next, old_state: previous } = event.data;
  if (next === null) {
    return null;
  }
  return {
    ...stateOf(registry, next),
    attributesOnly: previous !== null && previous.state === next.state,
    previous: previous?.state ?? null,
  };
};

interface HomeAssistantTarget {
  area_id?: string[];
  device_id?: string[];
  entity_id?: string[];
}

/** Home Assistant's target shape, from the layer's. */
export const haTarget = (
  target: Target | undefined
): Schema.JsonObject | undefined => {
  if (target === undefined) {
    return undefined;
  }
  const result: HomeAssistantTarget = {};
  if (target.areas) {
    result.area_id = [...target.areas];
  }
  if (target.devices) {
    result.device_id = [...target.devices];
  }
  if (target.entities) {
    result.entity_id = [...target.entities];
  }
  return Schema.decodeUnknownSync(Schema.JsonObject)(result);
};
