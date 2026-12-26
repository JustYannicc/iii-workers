// The question a person decides on: what a call does, and everything it reaches. A room, a device, a
// scene and a group are asked about by what is in them, each entity by name. Where that is more than
// the approval card shows, lights, speakers, plugs and the like are counted by kind in the first
// line, what guards, heats or can do harm is still named there, and the list follows whole. Those
// words are longer than the card, so person-approval takes only a yes to the call shown whole.
// Pure: no backend, no Effect.
import type { Schema } from "effect";
import { shownInFull } from "person-approval";

import type { Target } from "./contracts/shapes.ts";
import { withOutcome } from "./machine-actions.ts";
import { numberOf } from "./model.ts";
import { actsOn, alwaysNamed, COUNTED, isOpaque } from "./sensitive.ts";
import type { Judged } from "./sensitive.ts";
import type { Settings } from "./settings.ts";

/** What approval-gate's card shows of a text. */
const CARD = 256;
/** The least of an action's data the first line shows before it asks for fewer devices. */
const DATA_START = 40;

const UNSEEN = /[\s\p{C}]+/gu;

/** A name on one line: the list below the first line is one entity a line. */
const onOneLine = (name: string) => name.replaceAll(UNSEEN, " ").trim();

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
  /** An entity's setpoint now, by its attribute. */
  readonly setpoint: (id: string, key: string) => number | null;
  readonly withheld: (id: string) => boolean;
}

const SETPOINTS: ReadonlyMap<string, string> = new Map([
  ["temperature", ""],
  ["target_temp_low", "low "],
  ["target_temp_high", "high "],
]);

export const HEATERS: ReadonlySet<string> = new Set([
  "climate",
  "water_heater",
]);

export const degrees = (value: number | null, unit: string | null) =>
  value === null ? "unknown" : `${value} ${unit ?? "(unit unknown)"}`;

const nameOf = (entity: Judged) => {
  const name =
    entity.name === null || entity.name === entity.entity
      ? entity.deviceName
      : entity.name;
  return name === null ? null : onOneLine(name);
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
    : `${name} (${entity.kind.replaceAll("_", " ")})`;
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

/** What the call does to one entity, where the action alone does not say it. */
const doing =
  (call: AskedCall, { reached, sensitive, setpoint }: Reach) =>
  (entity: Judged, name: string) => {
    const { id, kind, unit } = entity;
    if (changesSetpoint(call, kind)) {
      return changeOf(call, setpoint, entity, name);
    }
    const inScene =
      kind !== "scene" && reached.some((each) => each.kind === "scene");
    if (!inScene || !alwaysNamed(sensitive, entity)) {
      return name;
    }
    if (HEATERS.has(kind)) {
      return `may change ${name}, now ${degrees(setpoint(id, "temperature"), unit)}`;
    }
    const [before, after] = IN_A_SCENE.get(kind) ?? ["may change", ""];
    return `${before} ${name}${after}`;
  };

const saying = (call: AskedCall, reach: Reach) => {
  const does = doing(call, reach);
  return (entity: Judged, name: string) =>
    isOpaque(entity)
      ? `${does(entity, name)} (can do more than is listed here)`
      : does(entity, name);
};

const counted = (entities: readonly Judged[]) =>
  [...COUNTED].flatMap(([kind, [one, many]]) => {
    const count = entities.filter((entity) => entity.kind === kind).length;
    return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
  });

const onTargets = (targets: readonly string[]) =>
  targets.length === 0 ? "" : ` on ${targets.join(", ")}`;

const places = (target: Target | undefined) => [
  ...(target?.devices ?? []).map((id) => `device ${id}`),
  ...(target?.areas ?? []).map((id) => `everything in ${id}`),
];

const withData = ({ data }: AskedCall) => {
  const given = Object.entries(data ?? {}).map(
    ([key, value]) => `${key} ${JSON.stringify(value)}`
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
  const must = visible.filter((entity) => alwaysNamed(reach.sensitive, entity));
  const others = visible.filter((entity) => !must.includes(entity));
  const hiddenCount = affected.length - visible.length;
  const hidden =
    hiddenCount === 0 ? [] : [`and ${hiddenCount} you keep hidden`];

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
    ...counted(others),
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
