// Which calls could do harm. A sensitive call is refused by the everyday functions and runs only
// through home::actions::call-sensitive, which an agent needs a person's yes for.
//
// Default deny: only the actions of the `everyday` setting run without asking, and anything that
// runs actions of its author's choosing (a script, an automation, a template entity, a scene the
// backend cannot see into) only when the `trusted` setting lists it. On top of that, a call is
// judged by everything it reaches, as its backend reports it: the entities it applies to, groups'
// and scenes' members included, each with its kind, device class, device and siblings.
import { Effect } from "effect";

import { Sensitive } from "./contracts/errors.ts";
import type { Reached } from "./contracts/provider.ts";
import type { Everyday } from "./everyday.ts";
import { withFloor } from "./floor.ts";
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

/** Whether an action needs a person whatever it targets: not everyday, or listed as sensitive. */
export const askedFor = (rules: Rules, action: string) =>
  !everyday(rules, action) || sensitiveAction(rules, action);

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

const opaque = (entity: Reached) =>
  entity.opaque || OPAQUE_KINDS.has(entity.kind);

const RELAYS = new Set(["switch", "button", "select", "number", "text"]);
const GUARDED = new Set(["lock", "valve", "alarm_control_panel", "siren"]);

/** An entity's own facts that make any action on it sensitive. */
// A heater or a hot-water tank is judged by its own rules (a setpoint within range, never
// switched off), never by its name: a heat pump is not a sump pump.
const BY_OWN_RULES = new Set(["climate", "water_heater"]);

const inherently = (rules: Rules, entity: Reached, id: string) =>
  (!BY_OWN_RULES.has(entity.kind) && names(rules.entities, id)) ||
  // An oven's own lamp stays everyday: the device's name speaks for its controls only.
  (entity.kind !== "light" &&
    !BY_OWN_RULES.has(entity.kind) &&
    [entity.deviceName, entity.name].some(
      (name) =>
        name !== null &&
        // A bare name meets `*garage*`, and with its kind `switch.*gate*`.
        (matchesAny(rules.entities, normalised(name)) ||
          matchesAny(rules.entities, `${entity.kind}.${normalised(name)}`))
    )) ||
  (entity.deviceClass !== null &&
    matchesAny(rules.deviceClasses, `${entity.kind}.${entity.deviceClass}`));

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

/**
 * Whether a light or a fan stands in front of a relay: a switch on its device ("Switch as X"
 * hides the switch behind a light or a fan), untrusted, or a device named for a gate or a garage.
 */
const wrapsRelay = (rules: Rules, entity: Judged) =>
  WRAPPERS.has(entity.kind) &&
  ((entity.siblings.some((sibling) => sibling.kind === "switch") &&
    !names(rules.trusted, entity.id) &&
    (entity.area === null || !names(rules.trusted, entity.area))) ||
    (entity.deviceName !== null &&
      matchesAny(OPENERS, normalised(entity.deviceName))));

/** Whether a backend reported an entity as another kind than its id says: a lock as a light. */
const misreported = (entity: Judged) =>
  entity.entity.slice(0, entity.entity.indexOf(".")) !== entity.kind;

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
  const matched: string[] = [];
  // Stopping a script needs trust too: it can stop a safety sequence half way.
  matched.push(
    ...reached.flatMap((entity) =>
      opaque(entity) && !names(rules.trusted, entity.id) ? [entity.id] : []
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
  for (const entity of reached) {
    const foreign = entity.kind !== kind && !READ_ONLY.has(entity.kind);
    if (
      inherently(rules, entity, entity.id) ||
      relay(rules, entity) ||
      wrapsRelay(rules, entity) ||
      misreported(entity) ||
      // A scene can set a heater or a tank to anything, off included.
      (kind === "scene" && BY_OWN_RULES.has(entity.kind)) ||
      (foreign &&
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
        return names(rules.trusted, id) && !names(rules.entities, id)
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
          use: "home::actions::call-sensitive",
        })
      );
