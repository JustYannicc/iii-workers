// How Operations' own shapes read in a line: whom an alarm reaches, in which hours, for which
// alerts, after how long. Whoever is left out of a line would be woken, or not, without anybody
// having agreed, so a shape with anything unknown in it refuses the call.
import { textAt, valueAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { after, eachOf, every, hasOnly, isList, isRecord } from "./parts.ts";

type Value = Schema.Json | undefined;

/** Somebody or something a call names by its kind and its id. */
export interface Ref {
  readonly id: string;
  readonly kind: string;
}

const refOf = (value: Value): readonly Ref[] => {
  const id = textAt(value, "id");
  const kind = textAt(value, "type");
  return id === undefined || kind === undefined ? [] : [{ id, kind }];
};

const below = (value: Value, steps: readonly string[]): readonly Value[] => {
  if (isList(value)) {
    return value.flatMap((each) => below(each, steps));
  }
  const [first, ...rest] = steps;
  return first === undefined ? [value] : below(valueAt(value, first), rest);
};

/** Everyone and everything a call names at `paths`, in order; a path goes through lists. */
export const refsAt = (given: Given, paths: readonly string[]) =>
  paths.flatMap((path) => below(given, path.split(".")).flatMap(refOf));

/** Nobody at all is called: Atlassian's words for it, in ours. */
const NOBODY = new Set(["none", "noone"]);

const calledBy = (kind: string, name: string) =>
  kind === "user" ? whole(name) : `the ${kind} ${whole(name)}`;

/** One of them, by the name the call carries; NOBODY where the call says so. */
const oneOf = (value: Schema.Json, name: string | undefined) => {
  if (!isRecord(value) || !hasOnly(value, ["id", "type"])) {
    return;
  }
  const kind = textAt(value, "type") ?? "";
  if (NOBODY.has(kind)) {
    return hasOnly(value, ["type"]) ? "NOBODY" : undefined;
  }
  return textAt(value, "id") === undefined || name === undefined
    ? undefined
    : calledBy(kind, name);
};

/** The names a call carries for its refs, those `ahead` of these left out. */
const namesFrom = (
  { given, names }: LineOf<string>,
  ahead: readonly string[]
) => names("whom").slice(refsAt(given, ahead).length);

/** One or several of them. `ahead` are the paths whose names the call carries before these. */
export const whom =
  (label: string, ...ahead: readonly string[]): Show =>
  (value, call) => {
    const names = namesFrom(call, ahead);
    let next = 0;
    const said = (isList(value) ? value : [value]).map((each) => {
      const name = names[next];
      next += refOf(each).length;
      return oneOf(each, name);
    });
    const list = every(said);
    return after(`${label} `, list?.length === 0 ? "NOBODY" : list?.join(", "));
  };

const two = (value: Schema.JsonObject, name: string) =>
  (textAt(value, name) ?? "").padStart(2, "0");
const isHour = (value: Value) =>
  Predicate.isNumber(value) && Number.isInteger(value);

const HOURS = ["endHour", "endMin", "startHour", "startMin"];
/** `09:00 to 17:00`, or `monday 09:00 to friday 17:00`. */
const hours = (value: Schema.Json, days: readonly string[] = []) => {
  if (
    !isRecord(value) ||
    !hasOnly(value, [...HOURS, ...days]) ||
    !HOURS.every((name) => isHour(value[name])) ||
    !days.every((name) => Predicate.isString(value[name]))
  ) {
    return;
  }
  const [from, until] = (["start", "end"] as const).map((when) => {
    const day = days.length === 0 ? "" : `${textAt(value, `${when}Day`)} `;
    return `${day}${two(value, `${when}Hour`)}:${two(value, `${when}Min`)}`;
  });
  return `${from} to ${until}`;
};

/** The hours something holds in, by day or by week; the only two kinds Atlassian names. */
export const onlyIn: Show = (value) => {
  if (value === null) {
    return "at all hours";
  }
  if (!isRecord(value)) {
    return;
  }
  const { restriction = null, restrictions = null, type } = value;
  if (type === "time-of-day" && hasOnly(value, ["restriction", "type"])) {
    return after("only ", hours(restriction));
  }
  return type === "weekday-and-time-of-day" &&
    hasOnly(value, ["restrictions", "type"])
    ? after(
        "only ",
        eachOf(restrictions, (each) =>
          hours(each, ["endDay", "startDay"])
        )?.join(" and ")
      )
    : undefined;
};

const WORD = /^[\w-]{1,40}$/u;
const plainOr = (words: string) => (WORD.test(words) ? words : whole(words));

/** One condition: `NOT extra-properties "env" equals "prod"`. */
const condition = (value: Schema.Json, at: number) => {
  if (
    !isRecord(value) ||
    !hasOnly(value, [
      "expectedValue",
      "field",
      "key",
      "not",
      "operation",
      "order",
    ])
  ) {
    return;
  }
  const {
    expectedValue,
    field,
    key,
    not = false,
    operation,
    order = at,
  } = value;
  if (
    !Predicate.isString(field) ||
    !Predicate.isString(operation) ||
    !Predicate.isBoolean(not) ||
    // Its place in the list is its order; another would say something nobody reads.
    order !== at
  ) {
    return;
  }
  const texts = [key, expectedValue].map((each) => each ?? "");
  return texts.every((each) => Predicate.isString(each))
    ? [
        not ? "NOT" : "",
        plainOr(field),
        texts[0] === "" ? "" : whole(texts[0] ?? ""),
        plainOr(operation),
        texts[1] === "" ? "" : whole(texts[1] ?? ""),
      ]
        .filter((part) => part !== "")
        .join(" ")
    : undefined;
};

const JOINED = new Map([
  ["match-all-conditions", "and"],
  ["match-any-condition", "or"],
]);

/** Several conditions, joined as `how` says. */
export const conditions = (value: Value, how: string) => {
  const between = JOINED.get(how);
  const said = eachOf(value, condition);
  return between === undefined || said === undefined || said.length === 0
    ? undefined
    : said.join(` ${between} `);
};

/** Which alerts something is for. */
export const criteria: Show = (value) => {
  if (!isRecord(value)) {
    return;
  }
  const type = textAt(value, "type") ?? "";
  if (type === "match-all") {
    return hasOnly(value, ["type"]) ? "for EVERY alert" : undefined;
  }
  if (type === "advanced-query") {
    // A tree of conditions beside the query would be a second word for the same, unread.
    return hasOnly(value, ["query", "type"]) && Predicate.isString(value.query)
      ? `for alerts that match ${whole(value.query)}`
      : undefined;
  }
  return hasOnly(value, ["conditions", "type"])
    ? after("for alerts where ", conditions(value.conditions, type))
    : undefined;
};

const minutes = (value: Value) =>
  Predicate.isNumber(value) ? `${value} min` : undefined;

const UNLESS = new Map([
  ["if-not-acked", "acknowledged"],
  ["if-not-closed", "closed"],
]);
/** Whom of a schedule or a team a step calls, by Atlassian's own description. */
const OF_THEM = new Map([
  ["admins", "the admins of "],
  ["all", "ALL of "],
  ["default", ""],
  ["next", "the next in "],
  ["previous", "the one before in "],
  ["random", "anybody of "],
  ["users", "the users of "],
]);

/** The steps of an escalation, each with its wait and whom it calls. */
export const steps: Show = (value, call) => {
  const names = call.names("whom");
  return after(
    "CALLS ",
    eachOf(value, (step, at) => {
      if (
        !isRecord(step) ||
        !hasOnly(step, ["condition", "delay", "notifyType", "recipient"])
      ) {
        return;
      }
      const { recipient = null } = step;
      const who = oneOf(recipient, names[at]);
      const wait = minutes(step.delay);
      const yet = UNLESS.get(textAt(step, "condition") ?? "");
      const which = OF_THEM.get(textAt(step, "notifyType") ?? "");
      if (
        who === undefined ||
        wait === undefined ||
        yet === undefined ||
        which === undefined
      ) {
        return;
      }
      return `${which}${who} after ${wait} unless ${yet}`;
    })?.join("; ")
  );
};

const REPEAT = [
  "closeAlertAfterAll",
  "count",
  "resetRecipientStates",
  "waitInterval",
];
const AGAIN = new Map<Value, string>([
  [false, "but not who acknowledged"],
  [true, "also who acknowledged"],
]);
const AT_THE_END = new Map<Value, string>([
  [false, "then leaving it open"],
  [true, "then CLOSING it"],
]);
/** Whether an escalation starts over. */
export const startingOver: Show = (value) => {
  if (value === null) {
    return "once";
  }
  if (!isRecord(value) || !hasOnly(value, REPEAT)) {
    return;
  }
  const { closeAlertAfterAll, count, resetRecipientStates, waitInterval } =
    value;
  const wait = minutes(waitInterval ?? null);
  if (
    wait === undefined ||
    (count !== undefined && !Predicate.isNumber(count)) ||
    ![closeAlertAfterAll, resetRecipientStates].every(
      (each) => each === undefined || Predicate.isBoolean(each)
    )
  ) {
    return;
  }
  const said = [
    count === undefined ? "" : `${count} times`,
    AGAIN.get(resetRecipientStates),
    AT_THE_END.get(closeAlertAfterAll),
  ].filter((part) => part !== undefined && part !== "");
  return `${waitInterval === 0 ? "not again" : `again after ${wait}`}${said.length === 0 ? "" : `, ${said.join(", ")}`}`;
};

/** By what and where somebody is told: `by sms at "+1 555 …"`. */
export const reachedAt = (value: Value) => {
  const method = textAt(value, "method");
  const to = textAt(value, "to");
  return isRecord(value) &&
    hasOnly(value, ["method", "to"]) &&
    method !== undefined &&
    to !== undefined
    ? `by ${plainOr(method)} at ${whole(to)}`
    : undefined;
};

/** The steps of somebody's own rule: how, where, after how long. */
export const ownSteps: Show = (value) =>
  after(
    "telling them ",
    eachOf(value, (step) => {
      if (
        !isRecord(step) ||
        !hasOnly(step, ["contact", "enabled", "sendAfter"])
      ) {
        return;
      }
      const { contact, enabled, sendAfter } = step;
      const how = reachedAt(contact);
      const wait = sendAfter === undefined ? "" : minutes(sendAfter);
      if (
        how === undefined ||
        wait === undefined ||
        !Predicate.isBoolean(enabled)
      ) {
        return;
      }
      return `${how}${wait === "" ? "" : ` after ${wait}`}${enabled ? "" : ", SWITCHED OFF"}`;
    })?.join("; ")
  );

/** Whether somebody's own rule starts over. */
export const again: Show = (value) => {
  if (!isRecord(value) || !hasOnly(value, ["enabled", "loopAfter"])) {
    return;
  }
  const wait = value.loopAfter === undefined ? "" : minutes(value.loopAfter);
  if (wait === undefined || !Predicate.isBoolean(value.enabled)) {
    return;
  }
  return value.enabled
    ? `again every ${wait === "" ? "while" : wait}`
    : `not again${wait === "" ? "" : ` after ${wait}`}`;
};

/** Texts by a name of their own: `"env" "prod"`. */
export const properties: Show = (value) =>
  isRecord(value)
    ? after(
        "with ",
        every(
          Object.entries(value).map(([name, held]) =>
            Predicate.isString(held)
              ? `${whole(name)} ${whole(held)}`
              : undefined
          )
        )?.join(", ")
      )
    : undefined;

/** What a maintenance does to each integration, sync or policy, by its name. */
export const switched: Show = (value, call) => {
  const names = call.names("whom");
  return eachOf(value, (rule, at) => {
    if (!isRecord(rule) || !hasOnly(rule, ["entity", "state"])) {
      return;
    }
    const { entity = null, state } = rule;
    const which = oneOf(entity, names[at]);
    if (state !== "disabled" && state !== "enabled") {
      return;
    }
    return after(state === "disabled" ? "OFF " : "ON ", which);
  })?.join(", ");
};
