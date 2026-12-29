// What an action on a target reaches, and the facts about each entity the home layer judges it
// by. Pure: the layer holds the rules; this only says what is there.
import { Schema } from "effect";
import type { Reached } from "smart-home/provider";

import type { Registry } from "./ha/backend.ts";
import type { RawDevice, RawEntity, RawState } from "./ha/raw.ts";
import { domainOf, text } from "./model.ts";

// homeassistant.turn_on and its kin act on entities of any domain.
const ACTS_ON_ANY = new Set(["homeassistant"]);

// A script's own actions: anything else under script.* runs the script of that name.
const SCRIPT_SERVICES = new Set(["turn_on", "turn_off", "toggle", "reload"]);

// What does whatever its author wrote.
const OPAQUE = new Set(["automation", "script"]);

// Platforms whose entities run what their author wrote, or work a switch their author chose, whatever
// that switch is wired to.
const AUTHORED = new Set([
  "command_line",
  "generic_hygrostat",
  "generic_thermostat",
  "switch",
  "switch_as_x",
  "template",
  "universal",
  "wake_on_lan",
]);

// Kinds such a platform makes. In YAML and without a unique id they have a state and no registry
// entry, so nothing says which platform they are of.
const AUTHORED_KINDS = new Set([
  "alarm_control_panel",
  "button",
  "climate",
  "cover",
  "fan",
  "humidifier",
  "light",
  "lock",
  "media_player",
  "number",
  "select",
  "switch",
  "vacuum",
  "water_heater",
]);

// Kinds that only report: an author wrote what they show, not what they do.
const REPORTING = new Set([
  "binary_sensor",
  "calendar",
  "event",
  "image",
  "sensor",
  "weather",
]);

// Entity domains from the registry and from the states: a YAML scene or automation without an
// id has a state but no registry entry.
const entityDomains = (registry: Registry, states: readonly RawState[]) =>
  new Set([
    ...[...registry.entities.keys()].map(domainOf),
    ...states.map((state) => domainOf(state.entity_id)),
  ]);

/**
 * Of the entities a target references (as Home Assistant expands it: areas, devices and their
 * child devices, floors, labels, old-style groups), those the action applies to. An action of an
 * entity domain (light.turn_on) applies to that domain's entities; an integration's own action
 * to that integration's; homeassistant.* to all of them. A script named as an action
 * (script.open_gate) is reached too.
 */
export const touchedBy = (
  registry: Registry,
  action: string,
  referenced: readonly string[],
  states: readonly RawState[]
): string[] => {
  const domain = domainOf(action);
  const service = action.slice(domain.length + 1);
  const named =
    domain === "script" && !SCRIPT_SERVICES.has(service) ? [action] : [];
  if (ACTS_ON_ANY.has(domain)) {
    return [...named, ...referenced];
  }
  if (domain === "script" || entityDomains(registry, states).has(domain)) {
    return [
      ...named,
      ...referenced.filter((entity) => domainOf(entity) === domain),
    ];
  }
  return [
    ...named,
    ...referenced.filter(
      (entity) => registry.entities.get(entity)?.platform === domain
    ),
  ];
};

/** Members of groups, scenes and speaker groups among the entities, theirs too, each entity once. */
export const withMembers = (
  entities: readonly string[],
  states: readonly RawState[]
): string[] => {
  const byId = new Map(states.map((state) => [state.entity_id, state]));
  const listed = (entity: string, attribute: "entity_id" | "group_members") => {
    const members = byId.get(entity)?.attributes[attribute];
    return Schema.is(Schema.Array(Schema.Json))(members)
      ? members.filter((member) => Schema.is(Schema.String)(member))
      : [];
  };
  // Players grouped to play as one follow each other, whichever of them is told, and whichever of
  // them says so.
  const speakers = states.flatMap(({ entity_id }) => {
    const members = listed(entity_id, "group_members");
    return members.length === 0 ? [] : [[entity_id, ...members]];
  });
  const seen = new Set<string>();
  const queue = [...entities];
  while (queue.length > 0) {
    const entity = queue.shift();
    if (entity === undefined || seen.has(entity)) {
      continue;
    }
    seen.add(entity);
    queue.push(
      ...listed(entity, "entity_id"),
      ...speakers.flatMap((group) => (group.includes(entity) ? group : []))
    );
  }
  return [...seen];
};

/** Nobody is home when no person is; a home with no person entity counts as nobody home. */
export const nobodyHome = (states: readonly RawState[]) =>
  !states.some(
    (state) => domainOf(state.entity_id) === "person" && state.state === "home"
  );

const deviceClassOf = (
  registry: Registry,
  byId: ReadonlyMap<string, RawState>,
  entity: string
) => {
  const known = registry.entities.get(entity);
  const fromState = byId.get(entity)?.attributes.device_class;
  return known?.device_class ?? known?.original_device_class ?? text(fromState);
};

const listsMembers = (state: RawState | undefined) => {
  const members = state?.attributes.entity_id;
  return Array.isArray(members) && members.length > 0;
};

/** Whether using it runs actions its author chose: a script, an automation, a template entity or one
 * that may be, a scene from an integration (whose scenes Home Assistant cannot see into). Home
 * Assistant's own scenes list what they set; one that does not, or lists nothing, is an integration's. */
const isOpaque = (
  registry: Registry,
  byId: ReadonlyMap<string, RawState>,
  entity: string
) => {
  const domain = domainOf(entity);
  const known = registry.entities.get(entity);
  const platform = known?.platform;
  return (
    OPAQUE.has(domain) ||
    (domain === "scene" &&
      ((platform ?? "homeassistant") !== "homeassistant" ||
        !listsMembers(byId.get(entity)))) ||
    (AUTHORED_KINDS.has(domain) && known === undefined) ||
    (!REPORTING.has(domain) && AUTHORED.has(platform ?? ""))
  );
};

// Home Assistant's colour modes but "onoff" and "unknown".
const DIMS = new Set<unknown>([
  "brightness",
  "color_temp",
  "hs",
  "rgb",
  "rgbw",
  "rgbww",
  "white",
  "xy",
]);

/** Whether a light's brightness or colour can be set: a relay behind a light only goes on and off. */
const isDimmable = (state: RawState | undefined) => {
  const modes = state?.attributes.supported_color_modes;
  return Array.isArray(modes) && modes.some((mode) => DIMS.has(mode));
};

// The kinds whose setpoint the layer reads in a unit.
const MEASURED = new Set(["climate", "water_heater"]);

// Hidden behind "Switch as X", or an add-on's own switch (stopping it stops the add-on).
const isHidden = (known: RawEntity | undefined) =>
  known?.hidden_by === "integration" || known?.platform === "hassio";

const deviceNameOf = (device: RawDevice | undefined) =>
  device?.name_by_user ?? device?.name ?? null;

/** Its own name as the person sees it: the friendly name, else the registry's. */
const nameOf = (
  byId: ReadonlyMap<string, RawState>,
  known: RawEntity | undefined,
  entity: string
) => text(byId.get(entity)?.attributes.friendly_name) ?? known?.name ?? null;

const deviceOf = (registry: Registry, deviceId: string | null) =>
  deviceId === null ? undefined : registry.devicesById.get(deviceId);

/** The other entities on an entity's device: id, kind and device class. */
const siblingsOf = (
  registry: Registry,
  byId: ReadonlyMap<string, RawState>,
  entity: string,
  deviceId: string | null
) =>
  deviceId === null
    ? []
    : (registry.entitiesByDevice.get(deviceId) ?? []).flatMap((other) =>
        other.entity_id === entity
          ? []
          : [
              {
                deviceClass: deviceClassOf(registry, byId, other.entity_id),
                entity: other.entity_id,
                kind: domainOf(other.entity_id),
              },
            ]
      );

/** The facts about each reached entity. */
export const factsOf = (
  registry: Registry,
  states: readonly RawState[],
  reached: readonly string[],
  /** What the target itself resolves to: act is sent these, the rest is judged only. */
  targeted: ReadonlySet<string>
): Reached[] => {
  const byId = new Map(states.map((state) => [state.entity_id, state]));
  return reached.map((entity) => {
    const known = registry.entities.get(entity);
    const device = deviceOf(registry, known?.device_id ?? null);
    return {
      // Its own area, else its device's: where the person may have trusted it.
      area: known?.area_id ?? device?.area_id ?? null,
      deviceClass: deviceClassOf(registry, byId, entity),
      deviceName: deviceNameOf(device),
      dimmable: domainOf(entity) === "light" && isDimmable(byId.get(entity)),
      entity,
      hidden: isHidden(known),
      kind: domainOf(entity),
      name: nameOf(byId, known, entity),
      opaque: isOpaque(registry, byId, entity),
      siblings: siblingsOf(registry, byId, entity, known?.device_id ?? null),
      targeted: targeted.has(entity),
      // A heater's or a tank's setpoint is in the unit Home Assistant keeps temperatures in.
      unit: MEASURED.has(domainOf(entity)) ? registry.temperatureUnit : null,
    };
  });
};
