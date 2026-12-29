// Which calls need approval. A sensitive call is refused by the everyday functions and runs only
// through smart-home::actions::call-sensitive, which an agent needs a person's yes for.
//
// Only exceptions can change without asking, subject to the everyday rules. Anything that
// runs actions of its author's choosing (a script, an automation, a template entity, a scene the
// backend cannot see into) also needs trust. On top of that, a call is
// judged by everything it reaches, as its backend reports it: the entities it applies to, groups'
// and scenes' members included, each with its kind, device class, device and siblings.
import { Effect } from "effect";

import {
  saysAlarm,
  saysGuardedDevice,
  saysHeater,
  saysHeats,
  saysOpens,
  saysOwnHeater,
  saysRelay,
  saysSupply,
  saysValve,
} from "./called.ts";
import { Sensitive } from "./contracts/errors.ts";
import type { Reached } from "./contracts/provider.ts";
import type { Everyday } from "./everyday.ts";
import { FLOOR_ENTITIES, withFloor } from "./floor.ts";
import { folded, matches, matchesAny, names } from "./model.ts";
import type { Settings } from "./settings.ts";

type Rules = Settings["sensitive"];

const kindOf = (action: string) => action.slice(0, action.indexOf("."));

export const sensitiveAction = (rules: Rules, action: string) =>
  matchesAny(withFloor(rules).actions, action);

/** Whether an entry of the `everyday` setting names the action, on some entity. */
export const everyday = (rules: Rules, action: string) =>
  rules.everyday.some((entry) => matches(entry.action, action));

/** A reached entity at the layer: its id and its area's id, both with the backend's name. */
export type Judged = Reached & { readonly id: string };

/** Whether an entry's conditions hold for one entity: its device class, or a person's trust. */
const holdsFor = (rules: Rules, entry: Everyday, entity: Judged) =>
  (entry.only?.deviceClasses === undefined ||
    (entity.deviceClass !== null &&
      entry.only.deviceClasses.includes(entity.deviceClass))) &&
  (entry.only?.trusted !== true ||
    names(rules.trusted, entity.id) ||
    (entity.area !== null && names(rules.trusted, entity.area)));

/**
 * The everyday entries that let this action run on these entities: the action matches, and the
 * entry's conditions hold for every reached entity of the action's kind (an entry with
 * conditions needs one to hold for). None: the action needs a person.
 */
export const entriesFor = (
  rules: Rules,
  action: string,
  reached: readonly Judged[]
) => {
  const own = reached.filter((entity) => entity.kind === kindOf(action));
  return rules.everyday.filter(
    (entry) =>
      matches(entry.action, action) &&
      (entry.only === undefined ||
        (own.length > 0 &&
          own.every((entity) => holdsFor(rules, entry, entity))))
  );
};

// These actions read or refresh state without changing a device.
const READS = new Set([
  "calendar.get_events",
  "weather.get_forecasts",
  "homeassistant.update_entity",
]);

const exempt = (rules: Rules, id: string, kind: string) =>
  rules.withoutAsking.includes(id) || rules.withoutAsking.includes(kind);

const needsPermission = (
  rules: Rules,
  action: string,
  reached: readonly Judged[]
) => {
  if (READS.has(action)) {
    return [];
  }
  if (reached.length === 0) {
    return [action];
  }
  return reached.flatMap(({ id, kind }) =>
    exempt(rules, id, kind) ? [] : [id]
  );
};

/** Whether an action needs a person before we even know its targets. */
export const askedFor = (rules: Rules, action: string) =>
  (!READS.has(action) && rules.withoutAsking.length === 0) ||
  !everyday(rules, action) ||
  sensitiveAction(rules, action);

// Kinds with nothing to turn on or off: homeassistant.turn_on and its kin pass them by.
const READ_ONLY = new Set([
  "sensor",
  "binary_sensor",
  "weather",
  "sun",
  "zone",
  "person",
  "device_tracker",
  "event",
  "image",
  "calendar",
  "update",
  "air_quality",
  "geo_location",
  "conversation",
  "stt",
  "tts",
  // A group does nothing itself: its members, reported beside it, are judged.
  "group",
]);

// What a generic turn_on of a robot really does.
const STARTS = new Map([
  ["lawn_mower", "lawn_mower.start_mowing"],
  ["vacuum", "vacuum.start"],
]);

/** The actions an entity of another kind is reached as: its own action of the same name. */
const asOwn = (kind: string, verb: string) => {
  const start = STARTS.get(kind);
  return verb === "turn_on" || verb === "toggle"
    ? [`${kind}.${verb}`, ...(start === undefined ? [] : [start])]
    : [`${kind}.${verb}`];
};

// Kinds whose action runs whatever its author wrote: opaque whatever a backend reports.
const OPAQUE_KINDS = new Set(["script", "automation"]);

// The verbs that run, stop or toggle what the target names. Any other verb is a name:
// script.unlock_front_door runs the script unlock_front_door, whatever the target says.
const OPAQUE_VERBS = new Set(["turn_on", "turn_off", "toggle", "trigger"]);

/** Whether using it does what its author wrote, which no backend can say. */
export const isOpaque = (entity: Reached) =>
  entity.opaque || OPAQUE_KINDS.has(entity.kind);

const RELAYS = new Set(["switch", "button", "select", "number", "text"]);
const GUARDED = new Set(["lock", "valve", "alarm_control_panel", "siren"]);

export const HEATERS: ReadonlySet<string> = new Set([
  "climate",
  "water_heater",
]);
// A heat pump or boiler can be the heater itself. Keep every other built-in pattern.
const HEATER_NAMES = FLOOR_ENTITIES.filter(
  (pattern) => pattern !== "*pump*" && pattern !== "*boiler*"
);

/** An explicit name rule applies even to a light, such as an oven's lamp. */
const inherently = (rules: Rules, entity: Judged, configured: Rules) => {
  const ids = HEATERS.has(entity.kind)
    ? [...HEATER_NAMES, ...configured.entities]
    : rules.entities;
  const patterns = entity.kind === "light" ? configured.entities : ids;
  return (
    names(ids, entity.id) ||
    [entity.deviceName, entity.name].some(
      (name) =>
        name !== null &&
        (matchesAny(patterns, normalised(name)) ||
          matchesAny(patterns, `${entity.kind}.${normalised(name)}`))
    ) ||
    (entity.deviceClass !== null &&
      matchesAny(rules.deviceClasses, `${entity.kind}.${entity.deviceClass}`))
  );
};

/** "Garage Door" as garage_door, "Kühlschrank" as kuhlschrank, so the name rules meet it. */
const normalised = (name: string) =>
  folded(name)
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_");

/** Whether a switch or the like is the relay of something guarded. */
const relay = (rules: Rules, entity: Reached) =>
  RELAYS.has(entity.kind) &&
  (entity.hidden ||
    entity.siblings.some(
      (sibling) =>
        GUARDED.has(sibling.kind) ||
        names(rules.entities, sibling.entity) ||
        (sibling.deviceClass !== null &&
          matchesAny(
            rules.deviceClasses,
            `${sibling.kind}.${sibling.deviceClass}`
          ))
    ));

// What a light or a fan named for an opener is: the relay of a gate or a garage door, dressed up.
const OPENERS = ["*garage*", "*gate*", "*garagentor*"];
const WRAPPERS = new Set(["light", "fan"]);

/** Whether a light or a fan is on a device named for a gate or a garage door. */
const onOpener = (entity: Judged) =>
  WRAPPERS.has(entity.kind) &&
  entity.deviceName !== null &&
  matchesAny(OPENERS, normalised(entity.deviceName));

/** Whether an entity sits on a heater's device: a radiator's child lock, its mode, its offset. */
export const onHeater = (entity: Judged) =>
  !HEATERS.has(entity.kind) &&
  entity.siblings.some(({ kind }) => HEATERS.has(kind));

// Kinds that can be a gate's relay or a heater's plug, whatever they are called.
const HINTED = new Set([
  ...RELAYS,
  "fan",
  "humidifier",
  "input_boolean",
  "light",
  "remote",
]);

/** A light that dims or changes colour is a lamp, whatever door or garage it is called after. */
const isLamp = (entity: Judged) =>
  entity.kind === "light" && entity.dimmable === true;

/**
 * Whether what it is called says that it opens, heats or sounds an alarm. A light that dims opens
 * nothing, but can be an infrared heater. On a heater's device only what it is called itself counts,
 * and only for a door or a gate, since a radiator's own switches sound like heating and valves; a valve
 * of the home's water or gas counts there too.
 */
const calledGuarded = (entity: Judged) => {
  if (!HINTED.has(entity.kind)) {
    return false;
  }
  const own = [normalised(entity.entity), normalised(entity.name ?? "")];
  const all = [...own, normalised(entity.deviceName ?? "")];
  const isPart = onHeater(entity);
  if (isLamp(entity)) {
    return !isPart && all.some(saysHeater);
  }
  return isPart
    ? own.some(saysOpens) || all.some(saysSupply)
    : all.some(
        (name) =>
          saysOpens(name) ||
          saysValve(name) ||
          saysHeats(name) ||
          saysAlarm(name)
      );
};

/** An id without its kind, as words: every light's id starts with "light". */
const localName = (entity: Judged) =>
  normalised(entity.entity.slice(entity.entity.indexOf(".") + 1));

/**
 * Whether a light or a fan is really a gate or a heater by what it is called. One that calls itself a
 * lamp is a lamp, and so is an oven's own: of the names of its device, only one that opens, holds back
 * the home's water or gas, or is a heater and nothing else counts.
 */
const standsInForGuarded = (entity: Judged) => {
  const own = [localName(entity), normalised(entity.name ?? "")];
  if (onHeater(entity)) {
    return calledGuarded(entity) || own.some(saysOwnHeater);
  }
  if (isLamp(entity)) {
    return calledGuarded(entity);
  }
  return (
    saysGuardedDevice(normalised(entity.deviceName ?? "")) ||
    (entity.kind === "light"
      ? own.some(saysRelay)
      : calledGuarded({ ...entity, deviceName: null }))
  );
};

/**
 * Whether a light or a fan stands in front of a relay: a switch on its device ("Switch as X"
 * hides the switch behind a light or a fan), untrusted, a device named for a gate or a garage, or
 * what it is called says that it opens or heats.
 */
const wrapsRelay = (rules: Rules, entity: Judged) =>
  WRAPPERS.has(entity.kind) &&
  ((entity.siblings.some((sibling) => sibling.kind === "switch") &&
    !names(rules.trusted, entity.id) &&
    (entity.area === null || !names(rules.trusted, entity.area))) ||
    onOpener(entity) ||
    standsInForGuarded(entity));

/** Whether a backend reported an entity as another kind than its id says: a lock as a light. */
const misreported = (entity: Judged) =>
  entity.entity.slice(0, entity.entity.indexOf(".")) !== entity.kind;

// Refreshing state does not also run a device action such as light.update_entity.
const actsOnOtherKind = (action: string, kind: string) =>
  action !== "homeassistant.update_entity" &&
  kind !== kindOf(action) &&
  !READ_ONLY.has(kind);

/**
 * Whether an action does anything to a kind it reaches. Only the generic homeassistant actions pass
 * a sensor by: an integration's own action can write one. A group's members stand beside it.
 */
export const actsOn = (action: string, kind: string) =>
  kind === kindOf(action) ||
  (kind !== "group" &&
    (kindOf(action) !== "homeassistant" || !READ_ONLY.has(kind)));

/** The kinds a question may count instead of naming each, as a person says one and several. */
export const COUNTED: ReadonlyMap<string, readonly [string, string]> = new Map([
  ["light", ["light", "lights"]],
  ["media_player", ["player", "players"]],
  ["switch", ["switch", "switches"]],
  ["fan", ["fan", "fans"]],
  ["humidifier", ["humidifier", "humidifiers"]],
  ["remote", ["remote", "remotes"]],
  ["input_boolean", ["helper", "helpers"]],
  ["button", ["button", "buttons"]],
  ["select", ["choice", "choices"]],
  ["number", ["number", "numbers"]],
  ["text", ["text field", "text fields"]],
  // An integration's own action can write these.
  ["sensor", ["sensor", "sensors"]],
  ["binary_sensor", ["on/off sensor", "on/off sensors"]],
  ["event", ["event", "events"]],
]);

/**
 * The rules that name an entity in a question; it asks by all of them whatever this says. A lamp that
 * dims is named by the person's own alone, since the floor's (`*garage_door*`, `*server*`) meet the
 * room it hangs in. One of a radiator's own switches about its valve opens no water.
 */
const namingRules = (setting: Rules, entity: Judged): Rules => {
  const rules = withFloor(setting);
  if (isLamp(entity)) {
    return setting;
  }
  return onHeater(entity)
    ? {
        ...rules,
        entities: [
          ...FLOOR_ENTITIES.filter((pattern) => pattern !== "switch.*valve*"),
          ...setting.entities,
        ],
      }
    : rules;
};

/**
 * Whether a question names an entity whatever the room: every kind not listed above (a lock, an
 * alarm, a cover, a valve, a siren, a camera, a heater), what does what its author wrote, whatever
 * the floor or the person's own always-ask rules guard, what is named for a door or a heater, and a number that is a
 * temperature.
 */
export const alwaysNamed = (setting: Rules, entity: Judged) => {
  const rules = withFloor(setting);
  return (
    !COUNTED.has(entity.kind) ||
    isOpaque(entity) ||
    calledGuarded(entity) ||
    (!isLamp(entity) && onOpener(entity)) ||
    (entity.kind === "number" && entity.deviceClass === "temperature") ||
    inherently(namingRules(setting, entity), entity, setting) ||
    relay(rules, entity) ||
    misreported(entity)
  );
};

/** The kinds of hidden entities a question says, since a person has to know that a lock is among them. */
export const saidWhenHidden = (setting: Rules, entity: Judged) =>
  !READ_ONLY.has(entity.kind) && alwaysNamed(setting, entity);

/** Whether a call turns a scene on, which can set a heater or a tank to anything, off included. */
const runsScene = (action: string, reached: readonly Judged[]) =>
  !READS.has(action) &&
  (kindOf(action) === "scene" || reached.some(({ kind }) => kind === "scene"));

/**
 * What in this call is sensitive, if anything: the action itself, or an entity it reaches. Each
 * reached entity comes with its layer id, which the name rules read.
 */
export const whatIsSensitive = (
  setting: Rules,
  action: string,
  reached: readonly Judged[],
  nobodyHome: boolean | "withheld"
): string[] => {
  const rules = withFloor(setting);
  // When people are withheld, neither the decision nor the reason may depend on presence.
  const away = (name: string) =>
    nobodyHome !== false && matchesAny(rules.away, name);
  const kind = kindOf(action);
  const verb = action.slice(kind.length + 1);
  const matched = needsPermission(rules, action, reached);
  // Stopping a script needs trust too: it can stop a safety sequence half way.
  matched.push(
    ...reached.flatMap((entity) =>
      isOpaque(entity) && !names(rules.trusted, entity.id) ? [entity.id] : []
    )
  );
  // A script or an automation run by action alone, or on a target its backend reported
  // nothing of that kind for: nothing to judge, so a person decides.
  if (
    OPAQUE_KINDS.has(kind) &&
    !reached.some((entity) => entity.kind === kind)
  ) {
    matched.push(action);
  }
  if (OPAQUE_KINDS.has(kind) && !OPAQUE_VERBS.has(verb)) {
    matched.push(...namedRuns(rules, action, reached));
  }
  if (
    !OPAQUE_KINDS.has(kind) &&
    entriesFor(rules, action, reached).length === 0
  ) {
    matched.push(action);
  }
  if (sensitiveAction(rules, action)) {
    matched.push(action);
  }
  if (away(action)) {
    matched.push(
      nobodyHome === "withheld" ? action : `${action} while nobody is home`
    );
  }
  const scene = runsScene(action, reached);
  for (const entity of reached) {
    if (
      inherently(rules, entity, setting) ||
      relay(rules, entity) ||
      wrapsRelay(rules, entity) ||
      misreported(entity) ||
      (scene && HEATERS.has(entity.kind)) ||
      (actsOnOtherKind(action, entity.kind) &&
        asOwn(entity.kind, verb).some(
          (own) =>
            entriesFor(rules, own, [entity]).length === 0 ||
            sensitiveAction(rules, own) ||
            away(own)
        ))
    ) {
      matched.push(entity.id);
    }
  }
  return [...new Set(matched)];
};

/**
 * What a script or automation action that names what it runs (script.<name>) runs, by layer id
 * on each backend the call reaches, where trust does not reach it: trusted under that name, and
 * nothing the floor guards.
 */
const namedRuns = (
  rules: Rules,
  action: string,
  reached: readonly Judged[]
) => {
  const backends = [
    ...new Set(reached.map(({ id }) => id.slice(0, id.indexOf(":")))),
  ];
  return backends.length === 0
    ? [action]
    : backends.flatMap((backend) => {
        const id = `${backend}:${action}`;
        return exempt(rules, id, kindOf(action)) &&
          names(rules.trusted, id) &&
          !names(rules.entities, id)
          ? []
          : [id];
      });
};

export const refuseSensitive = (matched: readonly string[]) =>
  matched.length === 0
    ? Effect.void
    : Effect.fail(
        new Sensitive({
          matched: [...matched],
          use: "smart-home::actions::ask",
        })
      );
