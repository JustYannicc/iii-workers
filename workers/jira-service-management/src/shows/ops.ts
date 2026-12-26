// How Operations' own shapes read in a line: whom an alarm reaches, for which alerts, after how
// long. Whoever is left out of a line would be woken, or not, without anybody
// having agreed, so a shape with anything unknown in it refuses the call.
import {
  addressSaid,
  quoted,
  shownId,
  textAt,
  valueAt,
  whole,
} from "atlassian";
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

/** One of those a line calls or switches: undefined for a kind or a shape nobody knows. */
interface Party extends Ref {
  readonly name: string;
}
const NO_ONE: Party = { id: "", kind: "", name: "NOBODY" };

/** Each of `values` with the name the call carries for it, in the order of `names`. */
export const partiesOf = (
  values: readonly Schema.Json[],
  names: readonly string[]
) => {
  let next = 0;
  return eachOf(values, (value): Party | undefined => {
    if (!isRecord(value) || !hasOnly(value, ["id", "type"])) {
      return;
    }
    const [ref] = refOf(value);
    if (ref === undefined) {
      const isNobody =
        NOBODY.has(textAt(value, "type") ?? "") && hasOnly(value, ["type"]);
      return isNobody ? NO_ONE : undefined;
    }
    const { [next]: name } = names;
    next += 1;
    return NOBODY.has(ref.kind) || name === undefined
      ? undefined
      : { ...ref, name };
  });
};

/** With this much room for each text, a line has room for the ids of the people it calls too. */
const ROOM = 30;
const isSame = (one: Party, other: Party) =>
  one.id === other.id && one.kind === other.kind;

const isPerson = ({ kind }: Party) => kind === "user";
/** What a line shows of one before its id: a thing's name may be cut there. */
const shownName = (party: Party, most: number) =>
  isPerson(party)
    ? whole(party.name)
    : `${party.kind} ${quoted(party.name, most)}`;

/**
 * How they read. A thing has its id beside its name where it first stands, a person where there is
 * room for it; both always have it where two read alike as the line shows them, cut or not.
 */
export const partiesSaid = (parties: readonly Party[], most: number) =>
  parties.map((party, place) => {
    if (party === NO_ONE) {
      return party.name;
    }
    const said = shownName(party, most);
    const hasTwin = parties.some(
      (other) => !isSame(other, party) && shownName(other, most) === said
    );
    const isFirst = parties.findIndex((one) => isSame(one, party)) === place;
    return hasTwin || (isPerson(party) ? most >= ROOM : isFirst)
      ? `${said} (id ${shownId(party.id)})`
      : said;
  });

/** Said after a list in which somebody stands by name alone. */
const leftOut = (parties: readonly Party[], most: number) => {
  const said = partiesSaid(parties, most);
  return parties.some(
    (party, place) => isPerson(party) && said[place] === shownName(party, most)
  )
    ? " (no ids)"
    : "";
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
    const parties = partiesOf(
      isList(value) ? value : [value],
      namesFrom(call, ahead)
    );
    if (parties === undefined) {
      return;
    }
    const said = partiesSaid(parties, call.most).join(", ") || "NOBODY";
    return `${label} ${said}${leftOut(parties, call.most)}`;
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

/** The type of conditions somebody wrote as a query. */
export const QUERY = "advanced-query";

/** Which alerts something is for. */
export const criteria: Show = (value) => {
  if (!isRecord(value)) {
    return;
  }
  const type = textAt(value, "type") ?? "";
  if (type === "match-all") {
    return hasOnly(value, ["type"]) ? "for EVERY alert" : undefined;
  }
  if (type === QUERY) {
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
  ["if-not-acked", "unless acknowledged"],
  ["if-not-closed", "unless closed"],
]);
/** Whom of a schedule or a team a step calls, by Atlassian's own description. */
export const OF_THEM = new Map([
  ["admins", "admins of "],
  ["all", "ALL of "],
  ["default", ""],
  ["next", "next in "],
  ["previous", "the one before in "],
  ["random", "anybody of "],
  ["users", "users of "],
]);

/** For a step that calls from where the one before it does; `next there` once it says whom of it. */
const SAME = "the same";
const BETWEEN = / (?:in|of) $/u;
const STEP = ["condition", "delay", "notifyType", "recipient"];

/**
 * The steps of an escalation, each with its wait and whom it calls. A line holds five of them only
 * if it says once what those in a row share: until when they call, and the schedule they call from.
 */
export const steps: Show = (value, call) => {
  const each: readonly Schema.Json[] = isList(value) ? value : [];
  const parties = partiesOf(
    each.map((step) => valueAt(step, "recipient") ?? null),
    call.names("whom")
  );
  const own = textAt(call.given, "teamId");
  const said = parties && partiesSaid(parties, call.most);
  const who = parties?.map((party, place) => {
    const { [place - 1]: last } = parties;
    if (party.kind === "team" && party.id === own) {
      return "this team";
    }
    return !isPerson(party) && last !== undefined && isSame(last, party)
      ? SAME
      : said?.[place];
  });
  let before = "";
  return after(
    "CALLS ",
    eachOf(value, (step, place) => {
      const wait = minutes(valueAt(step, "delay"));
      const until = UNLESS.get(textAt(step, "condition") ?? "");
      const which = OF_THEM.get(textAt(step, "notifyType") ?? "");
      if (
        !isRecord(step) ||
        !hasOnly(step, STEP) ||
        who?.[place] === undefined ||
        wait === undefined ||
        until === undefined ||
        which === undefined
      ) {
        return;
      }
      const isNew = until !== before;
      before = until;
      const whomOf =
        who[place] === SAME && which !== ""
          ? `${which.replace(BETWEEN, "")} there`
          : `${which}${who[place]}`;
      return `${isNew ? `${until}: ` : ""}${wait} ${whomOf}`;
    })
      ?.join(", ")
      .concat(leftOut(parties ?? [], call.most))
  );
};

const REPEAT = [
  "closeAlertAfterAll",
  "count",
  "resetRecipientStates",
  "waitInterval",
];
/** Whether an escalation starts over; what is left out is said as Atlassian takes it. */
export const startingOver: Show = (value) => {
  if (value === null) {
    return "once";
  }
  if (!isRecord(value) || !hasOnly(value, REPEAT)) {
    return;
  }
  // Atlassian's own, for what the call leaves out.
  const {
    closeAlertAfterAll = false,
    count = 1,
    resetRecipientStates = false,
    waitInterval = 0,
  } = value;
  const wait = minutes(waitInterval);
  if (
    wait === undefined ||
    !Predicate.isNumber(count) ||
    !Predicate.isBoolean(closeAlertAfterAll) ||
    !Predicate.isBoolean(resetRecipientStates)
  ) {
    return;
  }
  const then = closeAlertAfterAll ? "then CLOSING it" : "then leaving it open";
  if (waitInterval === 0) {
    // How often, and whom, says nothing of what does not start over.
    return hasOnly(value, ["closeAlertAfterAll", "waitInterval"])
      ? `not again, ${then}`
      : undefined;
  }
  return [
    `again after ${wait}`,
    `${count} times`,
    resetRecipientStates ? "also who acknowledged" : "but not who acknowledged",
    then,
  ].join(", ");
};

/** Where somebody is told: a mail address with what is odd about it, or a number. */
export const whereTold = (to: string, most: number) =>
  to.includes("@") ? addressSaid(to, most) : whole(to);

/** By what and where somebody is told: `by sms at "+1 555 …"`. */
export const reachedAt = (
  value: Value,
  { most }: Pick<LineOf<string>, "most">
) => {
  const method = textAt(value, "method");
  const to = textAt(value, "to");
  return isRecord(value) &&
    hasOnly(value, ["method", "to"]) &&
    method !== undefined &&
    to !== undefined
    ? `by ${plainOr(method)} at ${whereTold(to, most)}`
    : undefined;
};

/** The steps of somebody's own rule: how, where, after how long. */
export const ownSteps: Show = (value, call) =>
  after(
    "telling ",
    eachOf(value, (step) => {
      if (
        !isRecord(step) ||
        !hasOnly(step, ["contact", "enabled", "sendAfter"])
      ) {
        return;
      }
      const { contact, enabled, sendAfter } = step;
      const how = reachedAt(contact, call);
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
