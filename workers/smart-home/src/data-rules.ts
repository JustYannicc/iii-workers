// What an action's data allows. An everyday action is everyday only for the data keys its entry
// in the `everyday` setting names and the values each allows: any other key, any value outside, a
// template anywhere, or an entity id the target does not name needs a person. The judge reads it
// on every path (smart-home::actions::call, ask, the shortcuts). Pure: no backend, no Effect.
import { Schema } from "effect";

import type { Allowed, Everyday } from "./everyday.ts";
import { matches } from "./model.ts";
import type { Settings } from "./settings.ts";

type Rules = Settings["sensitive"];
type Data = Readonly<Record<string, Schema.Json>>;

/** What the judge knows of an entity a call reaches, for a setpoint: its kind and unit. */
export interface Measured {
  readonly kind: string;
  readonly unit: string | null;
}

// An entity id as a backend writes it (`kind.object`), or as the layer does, in any case, padded.
const ENTITY_ID = /^\s*(?:[a-z][a-z0-9-]*:)?[a-z0-9_]+\.[a-z0-9_]+\s*$/iu;

// What a template engine reads as code: Jinja's statements, expressions and comments.
const TEMPLATE = /\{\{|\{%|\{#/u;

const TEXT_LIMIT = 255;

// The kinds whose setpoint `of` names, so a setpoint is read in their unit.
const SETPOINT_KINDS: Readonly<Record<"heating" | "hotWater", string>> = {
  heating: "climate",
  hotWater: "water_heater",
};

const SETPOINT_ACTIONS = new Map<string, keyof typeof SETPOINT_KINDS>([
  ["climate.set_temperature", "heating"],
  ["water_heater.set_temperature", "hotWater"],
]);

const isText = Schema.is(Schema.String);
const isNumber = Schema.is(Schema.Finite);
const isFlag = Schema.is(Schema.Boolean);
const isList = Schema.is(Schema.Array(Schema.Json));
const isNumbers = Schema.is(Schema.Array(Schema.Finite));
const isTexts = Schema.is(Schema.Array(Schema.String));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** Every string at any depth of a value. */
const stringsIn = (value: Schema.Json): readonly string[] => {
  if (isText(value)) {
    return [value];
  }
  if (isList(value)) {
    return value.flatMap(stringsIn);
  }
  if (isObject(value)) {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
};

/** Whether a text names an entity: any part of it, split on commas, in any case. */
const namesEntity = (text: string) =>
  text.split(",").some((part) => ENTITY_ID.test(part));

/** A temperature in °C, from a value in `unit`; null when the unit is not one of temperature. */
const celsius = (value: number, unit: string | null) => {
  if (unit === "°C" || unit === "C") {
    return value;
  }
  if (unit === "°F" || unit === "F") {
    return ((value - 32) * 5) / 9;
  }
  return null;
};

const plainText = (value: Schema.Json) =>
  isText(value) &&
  value.length <= TEXT_LIMIT &&
  !TEMPLATE.test(value) &&
  !namesEntity(value);

interface Context {
  readonly targeted: ReadonlySet<string>;
  readonly reached: readonly Measured[];
}

type Check<K extends Allowed["kind"]> = (
  value: Schema.Json,
  allowed: Extract<Allowed, { kind: K }>,
  rules: Rules,
  context: Context
) => boolean;

const inRange: Check<"range"> = (value, allowed) =>
  isNumber(value) && value >= allowed.min && value <= allowed.max;

const isOneOf: Check<"oneOf"> = (value, allowed) =>
  (isText(value) || isNumber(value)) && allowed.values.includes(value);

const isPlainTexts: Check<"texts"> = (value) =>
  isTexts(value) && value.every(plainText);

const isColour: Check<"numbers"> = (value, allowed) =>
  isNumbers(value) &&
  value.length <= allowed.most &&
  value.every((n) => n >= allowed.min && n <= allowed.max);

/** A setpoint within range in °C, read in the unit of every entity of its kind the call reaches. */
const isSetpoint: Check<"setpoint"> = (value, allowed, rules, context) => {
  const range = rules.setpoint[allowed.of];
  const measured = context.reached.filter(
    (each) => each.kind === SETPOINT_KINDS[allowed.of]
  );
  return (
    isNumber(value) &&
    measured.length > 0 &&
    measured.every((each) => {
      const degrees = celsius(value, each.unit);
      return degrees !== null && degrees >= range.min && degrees <= range.max;
    })
  );
};

// A media id is a scheme and plain id characters: no second address after the scheme, no `..`,
// no query, no escapes.
const MEDIA_ID = /^[a-z][a-z0-9_+-]*:(?:\/\/)?[A-Za-z0-9_.:/-]+$/u;

const plainMediaId = (value: string) => {
  const parts = value.split("://");
  return (
    MEDIA_ID.test(value) &&
    !value.includes("..") &&
    parts.length <= 2 &&
    // An address hidden after a scheme of its own, as in a Spotify id carrying a web address.
    (parts.length === 1 || !(parts[0] ?? "").includes(":"))
  );
};

const isPlayable: Check<"media"> = (value, allowed) =>
  isText(value) &&
  plainMediaId(value) &&
  allowed.patterns.some((pattern) => matches(pattern, value));

const isTargeted: Check<"targets"> = (value, _allowed, _rules, context) =>
  isTexts(value) &&
  value.every((id) => context.targeted.has(id.trim().toLowerCase()));

/** Whether a value is what `allowed` lets through. */
const fits = (
  value: Schema.Json,
  allowed: Allowed,
  rules: Rules,
  context: Context
): boolean => {
  switch (allowed.kind) {
    case "range": {
      return inRange(value, allowed, rules, context);
    }
    case "oneOf": {
      return isOneOf(value, allowed, rules, context);
    }
    case "flag": {
      return isFlag(value);
    }
    case "text": {
      return plainText(value);
    }
    case "texts": {
      return isPlainTexts(value, allowed, rules, context);
    }
    case "numbers": {
      return isColour(value, allowed, rules, context);
    }
    case "setpoint": {
      return isSetpoint(value, allowed, rules, context);
    }
    case "media": {
      return isPlayable(value, allowed, rules, context);
    }
    case "targets": {
      return isTargeted(value, allowed, rules, context);
    }
    default: {
      return false;
    }
  }
};

/** Why one entry does not let this data through; empty when it does. */
const againstEntry = (
  rules: Rules,
  entry: Everyday,
  data: Data,
  context: Context
) =>
  Object.entries(data).flatMap(([key, value]) => {
    const allowed = entry.data[key];
    if (allowed === undefined) {
      return [`data key ${key} (not one this action takes without a person)`];
    }
    return fits(value, allowed, rules, context)
      ? []
      : [`data key ${key} holds what it does not take without a person`];
  });

/**
 * The ids data may name: the target's, and each without its backend, as that backend writes it. Every
 * backend of the call is sent the same data and reads such an id as its own, so with several it counts
 * only where the target names it on each.
 */
const targetedIn = (targetIds: readonly string[]) => {
  const full = new Set(targetIds.map((id) => id.toLowerCase()));
  const backends = new Set(
    [...full].map((id) => id.slice(0, id.indexOf(":") + 1))
  );
  const own = [...full].flatMap((id) => {
    const local = id.slice(id.indexOf(":") + 1);
    return [...backends].every((backend) => full.has(backend + local))
      ? [local]
      : [];
  });
  return new Set([...full, ...own]);
};

/**
 * What in an action's data needs a person: a template anywhere, or an entity id anywhere that the
 * target does not name, whatever the action (a trusted script's variables included); and, for an
 * action the `everyday` setting names, data that no entry for it lets through whole.
 */
export const whatDataAsks = (
  rules: Rules,
  action: string,
  data: Data | undefined,
  context: {
    readonly entries: readonly Everyday[];
    readonly targetIds: readonly string[];
    readonly reached: readonly Measured[];
  }
): string[] => {
  const { entries } = context;
  if (data === undefined) {
    return [];
  }
  const targeted = targetedIn(context.targetIds);
  // Even a custom everyday entry cannot widen the configured temperature limits.
  const temperatures = SETPOINT_ACTIONS.get(action);
  const strings = stringsIn(data);
  const always = [
    ...(temperatures === undefined
      ? []
      : Object.entries(data).flatMap(([key, value]) =>
          ["temperature", "target_temp_low", "target_temp_high"].includes(
            key
          ) &&
          !isSetpoint(value, { kind: "setpoint", of: temperatures }, rules, {
            reached: context.reached,
            targeted,
          })
            ? [`data key ${key} holds what it does not take without a person`]
            : []
        )),
    ...(strings.some((text) => TEMPLATE.test(text))
      ? ["a template in data"]
      : []),
    ...strings
      .flatMap((text) => text.split(","))
      .filter(
        (part) =>
          ENTITY_ID.test(part) && !targeted.has(part.trim().toLowerCase())
      )
      .map((part) => `${part.trim()} in data (only a target is judged)`),
  ];
  if (entries.length === 0) {
    return always;
  }
  const tried = entries.map((entry) =>
    againstEntry(rules, entry, data, {
      reached: context.reached,
      targeted,
    })
  );
  const passed = tried.some((why) => why.length === 0);
  return [...always, ...(passed ? [] : (tried[0] ?? []))];
};
