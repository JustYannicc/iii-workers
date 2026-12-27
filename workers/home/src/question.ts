// The question a person decides on: what a call does, and everything it reaches. A room, a device, a
// scene and a group are asked about by what is in them, each entity by name. Where that is more than
// the approval card shows, lights, speakers, plugs and the like are counted by kind in the first
// line, what guards, heats or can do harm is still named there, and the list follows whole. Those
// words are longer than the card, so person-approval takes only a yes to the call shown whole.
// Pure: no backend, no Effect.
import { Schema } from "effect";
import { shownInFull } from "person-approval";

import type { Target } from "./contracts/shapes.ts";
import { withOutcome } from "./machine-actions.ts";
import { kindOfId, numberOf } from "./model.ts";
import {
  actsOn,
  alwaysNamed,
  COUNTED,
  guardedId,
  HEATERS,
  isOpaque,
  onHeater,
  saidWhenHidden,
} from "./sensitive.ts";
import type { Judged } from "./sensitive.ts";
import type { Settings } from "./settings.ts";

/** What approval-gate's card shows of a text. */
const CARD = 256;
/** The least of an action's data the first line shows before it asks for fewer devices. */
const DATA_START = 40;

// Nothing of these is seen, the blank Braille pattern among them.
const UNSEEN = /[\s\p{C}\p{Default_Ignorable_Code_Point}\u2800]+/gu;
// The same in a value, and what turns the text around it; the two signs an emoji is joined with stay.
const MISLEADING =
  /(?!\u200D|\uFE0F)[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const PLAIN_KEY = /^[\w.-]+$/u;

/**
 * A device's name on one line, without the signs the question itself is built from, so that no name
 * reads as more of the question; null where nothing of it would be seen.
 */
const readable = (name: string) => {
  const clean = name
    .replaceAll(UNSEEN, " ")
    .replaceAll(";", ",")
    .replaceAll("(", "[")
    .replaceAll(")", "]")
    .replaceAll('"', "'")
    .trim();
  return clean === "" ? null : clean;
};

/** A value as JSON, with every character a person would not see written out. */
const jsonOf = (value: Schema.Json) =>
  JSON.stringify(value).replaceAll(
    MISLEADING,
    (sign) => `\\u{${(sign.codePointAt(0) ?? 0).toString(16)}}`
  );

// Counted in code points, as the gate counts them.
const signsOf = (text: string) => Array.from(text, (sign) => sign);
const lengthOf = (text: string) => signsOf(text).length;

export interface AskedCall {
  readonly action: string;
  readonly backend?: string | undefined;
  readonly data?: Readonly<Record<string, Schema.Json>> | undefined;
  readonly target?: Target | undefined;
}

/** What the question is made from, beside the call. */
export interface Reach {
  readonly reached: readonly Judged[];
  readonly sensitive: Settings["sensitive"];
  /** What a number that was read holds now, and in which unit. */
  readonly held: (
    id: string
  ) =>
    | { readonly unit: string | null; readonly value: number | null }
    | undefined;
  /** An entity's setpoint now, by its attribute. */
  readonly setpoint: (id: string, key: string) => number | null;
  readonly withheld: (id: string) => boolean;
}

const SETPOINTS: ReadonlyMap<string, string> = new Map([
  ["temperature", ""],
  ["target_temp_low", "low "],
  ["target_temp_high", "high "],
]);

export const degrees = (value: number | null, unit: string | null) =>
  value === null ? "unknown" : `${value} ${unit ?? "(unit unknown)"}`;

const nameOf = (entity: Judged) => {
  const own = entity.name === entity.entity ? null : entity.name;
  return readable(own ?? "") ?? readable(entity.deviceName ?? "");
};

/** An entity as the person knows it: its name and area beside its id, which stays the binding part. */
const inFull = (entity: Judged) => {
  const name = nameOf(entity);
  const facts = [
    ...(name === null ? [] : [name]),
    ...(entity.area === null ? [] : [`in ${entity.area}`]),
  ];
  return facts.length === 0 ? entity.id : `${entity.id} (${facts.join(", ")})`;
};

/** An entity in the first line of a longer question: its id and area stand in the list below. */
const inShort = (entity: Judged) => {
  const name = nameOf(entity);
  return name === null
    ? entity.entity
    : `"${name}" (${entity.kind.replaceAll("_", " ")})`;
};

// A backend says what a scene sets, not to what.
const IN_A_SCENE: ReadonlyMap<string, readonly [string, string]> = new Map([
  ["alarm_control_panel", ["may arm or disarm", ""]],
  ["camera", ["may turn", " on or off"]],
  ["cover", ["may open or close", ""]],
  ["lock", ["may lock or unlock", ""]],
  ["siren", ["may sound or silence", ""]],
  ["valve", ["may open or close", ""]],
]);

/** Whether the call sets a heater of this kind to a temperature. */
export const changesSetpoint = ({ action, data }: AskedCall, kind: string) =>
  HEATERS.has(kind) &&
  action === `${kind}.set_temperature` &&
  [...SETPOINTS.keys()].some((key) => data?.[key] !== undefined);

/** A heater with each setpoint the call changes, before and after. */
export const changeOf = (
  { data }: AskedCall,
  setpoint: Reach["setpoint"],
  heater: Judged,
  name = inFull(heater)
) => {
  const changes = [...SETPOINTS].flatMap(([key, label]) =>
    data?.[key] === undefined
      ? []
      : [
          `${label}from ${degrees(setpoint(heater.id, key), heater.unit)} to ${degrees(numberOf(data[key]), heater.unit)}`,
        ]
  );
  return `${name} ${changes.join(", ")}`;
};

const TEMPERATURE_UNIT = /^°[CF]$/u;

/** Whether the call sets a number that is a temperature: a radiator's comfort setting, say. */
const setsHeatingNumber = (
  { action, data }: AskedCall,
  held: Reach["held"],
  { deviceClass, id, kind }: Judged
) =>
  kind === "number" &&
  action === "number.set_value" &&
  numberOf(data?.value) !== null &&
  (deviceClass === "temperature" ||
    TEMPERATURE_UNIT.test(held(id)?.unit ?? ""));

/** The backend a layer id names. */
const backendOf = (id: string) => id.slice(0, id.indexOf(":"));

/** A heater's own switch or number where its heater is not reached, and so not named beside it. */
const isStray = (reach: Reach, entity: Judged) =>
  onHeater(entity) &&
  !reach.reached.some(
    ({ id, kind }) =>
      HEATERS.has(kind) &&
      !reach.withheld(id) &&
      entity.siblings.some(
        (sibling) => id === `${backendOf(entity.id)}:${sibling.entity}`
      )
  );

/** Whether the question names an entity in its first line, rather than count it. */
const isNamed = (call: AskedCall, reach: Reach, entity: Judged) =>
  alwaysNamed(reach.sensitive, entity) ||
  setsHeatingNumber(call, reach.held, entity) ||
  isStray(reach, entity);

/** An entity's name, with the heater it belongs to where that is not named itself. */
const withHeater = (
  call: AskedCall,
  reach: Reach,
  entity: Judged,
  name: string
) => {
  const device = readable(entity.deviceName ?? "");
  const own = nameOf(entity);
  return device === null ||
    own === device ||
    !(
      isStray(reach, entity) ||
      (onHeater(entity) && setsHeatingNumber(call, reach.held, entity))
    )
    ? name
    : `${name} of "${device}"`;
};

/** What the call does to one entity, where the action alone does not say it. */
const doing =
  (call: AskedCall, reach: Reach) => (entity: Judged, bare: string) => {
    const { held, reached, setpoint } = reach;
    const { id, kind, unit } = entity;
    const name = withHeater(call, reach, entity, bare);
    if (setsHeatingNumber(call, held, entity)) {
      const now = held(id);
      const unitNow = now?.unit ?? null;
      return `${name} from ${degrees(now?.value ?? null, unitNow)} to ${degrees(numberOf(call.data?.value), unitNow)}`;
    }
    if (changesSetpoint(call, kind)) {
      return changeOf(call, setpoint, entity, name);
    }
    // What the call acts on itself is not softened by a scene beside it.
    const byScene =
      !entity.targeted &&
      kind !== "scene" &&
      reached.some((each) => each.kind === "scene");
    if (!byScene || !isNamed(call, reach, entity)) {
      return name;
    }
    if (HEATERS.has(kind)) {
      return `may change ${name}, now ${degrees(setpoint(id, "temperature"), unit)}`;
    }
    const [before, after] = IN_A_SCENE.get(kind) ?? ["may change", ""];
    return `${before} ${name}${after}`;
  };

const UNLISTED = " (can do more than is listed here)";

const saying = (call: AskedCall, reach: Reach) => {
  const does = doing(call, reach);
  return (entity: Judged, name: string) =>
    isOpaque(entity) ? `${does(entity, name)}${UNLISTED}` : does(entity, name);
};

const KINDS_AS_SAID: ReadonlyMap<string, string> = new Map([
  ["alarm_control_panel", "alarm"],
  ["climate", "heater"],
  ["water_heater", "hot-water tank"],
]);

/** How many a person keeps hidden, never which; and the kind of one that is always named. */
const hiddenOf = (
  hidden: readonly Judged[],
  setting: Reach["sensitive"]
): string[] => {
  if (hidden.length === 0) {
    return [];
  }
  const kinds = hidden.flatMap((entity) =>
    saidWhenHidden(setting, entity)
      ? [KINDS_AS_SAID.get(entity.kind) ?? entity.kind.replaceAll("_", " ")]
      : []
  );
  const among = [...new Set(kinds)].map((kind) => {
    const count = kinds.filter((each) => each === kind).length;
    return `${count} ${kind}${count === 1 ? "" : "s"}`;
  });
  return [
    `and ${hidden.length} you keep hidden${among.length === 0 ? "" : `, among them ${among.join(", ")}`}${hidden.some(isOpaque) ? UNLISTED : ""}`,
  ];
};

/** How many of each kind, as one part of the line: "9 lights, 2 players". */
const countedKinds = (kinds: readonly string[]) => {
  const counts = [...COUNTED].flatMap(([kind, [one, many]]) => {
    const count = kinds.filter((each) => each === kind).length;
    return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
  });
  return counts.length === 0 ? [] : [counts.join(", ")];
};

const isStates = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** What scene.apply sets, which stands in its data alone: what guards or heats first, by id. */
const applied = ({ action, data }: AskedCall, setting: Reach["sensitive"]) => {
  const states = data?.entities;
  if (action !== "scene.apply" || !isStates(states)) {
    return [];
  }
  const ids = Object.keys(states);
  return [
    ...ids.flatMap((id) =>
      guardedId(setting, id)
        ? [`${jsonOf(id)} to ${jsonOf(states[id] ?? null)}`]
        : []
    ),
    ...countedKinds(
      ids.flatMap((id) => (guardedId(setting, id) ? [] : [kindOfId(id)]))
    ),
  ];
};

const onTargets = (targets: readonly string[]) =>
  targets.length === 0 ? "" : ` on ${targets.join(", ")}`;

const places = (target: Target | undefined) => [
  ...(target?.devices ?? []).map((id) => `device ${id}`),
  ...(target?.areas ?? []).map((id) => `everything in ${id}`),
];

const withData = ({ data }: AskedCall) => {
  const given = Object.entries(data ?? {}).map(
    ([key, value]) =>
      `${PLAIN_KEY.test(key) ? key : jsonOf(key)} ${jsonOf(value)}`
  );
  return given.length === 0 ? "" : `, with ${given.join(", ")}`;
};

const onBackend = ({ backend }: AskedCall) =>
  backend === undefined ? "" : ` (backend ${backend})`;

/** The call as asked: the action, what it was asked for and the data. */
export const askedFor = (call: AskedCall, targets: readonly string[]) =>
  `${call.action}${onTargets([...targets, ...places(call.target)])}${onBackend(call)}${withData(call)}`;

/** The start of an action's data in the room there is, or undefined where too little would show. */
const startOf = (data: string, room: number) => {
  if (lengthOf(data) <= room) {
    return data;
  }
  return room < DATA_START
    ? undefined
    : `${signsOf(data)
        .slice(0, room - 1)
        .join("")}…`;
};

const MORE = ". Open the whole call for all of it.";

/**
 * The words a person allows, or undefined where even the first line of a longer question has no
 * room for all it must name: then the call has to be asked for in smaller parts.
 */
export const questionOf = (
  call: AskedCall,
  reach: Reach
): string | undefined => {
  const says = saying(call, reach);
  const named = call.target?.entities ?? [];
  // What the action does nothing to, such as a sensor in a room, is not part of what it reaches.
  const affected = reach.reached.filter(
    ({ id, kind }) => named.includes(id) || actsOn(call.action, kind)
  );
  const visible = affected.filter(({ id }) => !reach.withheld(id));
  const must = visible.filter((entity) => isNamed(call, reach, entity));
  const others = visible.filter((entity) => !must.includes(entity));
  const hidden = hiddenOf(
    affected.filter(({ id }) => reach.withheld(id)),
    reach.sensitive
  );

  // One the backend did not report is still named, by its id.
  const targets = named.map((id) => {
    const entity = visible.find((each) => each.id === id);
    return entity === undefined ? id : says(entity, inFull(entity));
  });
  const data = withData(call);
  const base = askedFor(call, targets);
  const beyond = [
    ...[...must, ...others].flatMap((entity) =>
      named.includes(entity.id) ? [] : [says(entity, inFull(entity))]
    ),
    ...hidden,
    // A device may take an action of which its backend reports no entity.
    ...(affected.length === 0 && places(call.target).length > 0
      ? ["what your home does not say"]
      : []),
  ];
  const whole = withOutcome(
    call.action,
    beyond.length === 0 ? base : `${base}. Reaches: ${beyond.join("; ")}`
  );
  if (shownInFull(whole)) {
    return whole;
  }

  // A scene or a group named is what was asked for; what is in it follows, named or counted.
  const holders = visible.filter(
    ({ id, kind }) =>
      named.includes(id) && (kind === "scene" || kind === "group")
  );
  const isHolder = (entity: Judged) => holders.includes(entity);
  const parts = [
    ...named.filter((id) => !visible.some((entity) => entity.id === id)),
    ...must.flatMap((entity) =>
      isHolder(entity) ? [] : [says(entity, inShort(entity))]
    ),
    ...countedKinds(others.map(({ kind }) => kind)),
    ...applied(call, reach.sensitive),
    ...hidden,
  ];
  const on = onTargets([
    ...holders.map((entity) => says(entity, inShort(entity))),
    ...places(call.target),
  ]);
  const head = withOutcome(
    call.action,
    `${call.action}${on}${onBackend(call)}${parts.length === 0 ? "" : `: ${parts.join("; ")}`}`
  );
  const start = startOf(data, CARD - lengthOf(head) - lengthOf(MORE));
  if (start === undefined || lengthOf(head) + lengthOf(MORE) > CARD) {
    return;
  }
  const list =
    beyond.length === 0 ? base : `${base}\nReaches:\n- ${beyond.join("\n- ")}`;
  return `${head}${start}${MORE}\n${list}`;
};

/** The line of a question the card shows: all of a short one, the first line of a longer one. */
export const firstLine = (words: string) => words.split("\n", 1)[0] ?? words;
