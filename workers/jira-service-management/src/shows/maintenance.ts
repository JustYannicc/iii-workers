// What a maintenance does while it runs. An integration or a sync that is off brings no alarms. A
// policy is the other way round: one that works can hold alarms back, so one that is off lets them
// through. Each stands with its kind and with ON or OFF, and the line says which of these follows.
import { listAt, shownId, textAt, textsAt, valueAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import type { Schema } from "effect";

import { NAMELESS, ROOM } from "./named.ts";
import { partiesOf, partiesSaid } from "./ops.ts";
import { after, eachOf, hasOnly, isList, isRecord } from "./parts.ts";

/** One thing a maintenance switches. */
interface Switch {
  /** As the line shows an id: the end of a long one. */
  readonly id: string;
  readonly isOn: boolean;
  readonly kind: string;
  readonly name: string;
}

const POLICY = "policy";
const ON = "enabled";
const OFF = "disabled";
const isPolicy = ({ kind }: Switch) => kind === POLICY;

/** How a name says one: `OFF policy Quiet hours (id …1e9b42)`. */
export const switchName = (
  state: string,
  { id, kind, name }: Pick<Switch, "id" | "kind" | "name">
) =>
  state === ON || state === OFF
    ? `${state === ON ? "ON" : "OFF"} ${kind} ${name} (id ${shownId(id)})`
    : undefined;
const SAID = /^(?<state>ON|OFF) (?<kind>\w+) (?<name>.*) \(id (?<id>\S+)\)$/su;

const switchIn = (said: string): Switch | undefined => {
  const { id, kind, name, state } = SAID.exec(said)?.groups ?? {};
  return id === undefined || kind === undefined || name === undefined
    ? undefined
    : { id, isOn: state === "ON", kind, name };
};
/** What the maintenance switches now, by the names the call carries. */
const nowOf = (given: Given) =>
  textsAt(given, "names", "now").flatMap((said) => switchIn(said) ?? []);
/** What it switches from now on, as far as what follows depends on it; without a new list, the same. */
const nextOf = (given: Given): readonly Switch[] =>
  valueAt(given, "body", "rules") === undefined
    ? nowOf(given)
    : listAt(given, "body", "rules").map((rule) => ({
        id: shownId(textAt(rule, "entity", "id") ?? ""),
        isOn: textAt(rule, "state") === ON,
        kind: textAt(rule, "entity", "type") ?? "",
        name: "",
      }));
/** What a new list no longer switches as it is switched now. */
const droppedBy = (given: Given) => {
  const next = nextOf(given);
  return nowOf(given).filter(
    ({ id, isOn, kind }) =>
      !next.some(
        (each) => each.id === id && each.kind === kind && each.isOn === isOn
      )
  );
};

/** Why a call whose `names.now` leaves out what follows from it is refused before anyone is asked. */
export const nowUnclear = (given: Given) =>
  textsAt(given, "names", "now").every((said) => switchIn(said) !== undefined)
    ? undefined
    : "names.now has to say ON or OFF, the kind, the name and the end of the id of each, as in: OFF policy Quiet hours (id …1e9b42)";
/** Why a new list that holds nothing is refused: it would drop everything, and read as no change. */
export const dropsAll = (given: Given) =>
  valueAt(given, "body", "rules") !== undefined &&
  listAt(given, "body", "rules").length === 0
    ? "body.rules has to hold what it switches from now on, or be left out to keep that as it is: a maintenance that switches nothing is ended or deleted"
    : undefined;

/** A deletion has nothing else to cut: there ids go first, and below this the words. */
const WORDS = 16;
type Call = Pick<LineOf<string>, "given" | "most">;

const plain = ({ isOn, kind, name }: Switch) =>
  `${isOn ? "ON" : "OFF"} ${kind} ${whole(name)}`;
/** What the maintenance switches now; two that read the same, and one without a name, always have their ids. */
export const switches = ({ given, most }: Call) => {
  const now = nowOf(given);
  return (
    now
      .map((each) =>
        most >= ROOM ||
        each.name === NAMELESS ||
        now.some((other) => other !== each && plain(other) === plain(each))
          ? `${plain(each)} (id ${each.id})`
          : plain(each)
      )
      .join(", ") || "nothing"
  );
};

/** What a policy that works can do: a team's can also delay, one of the whole site cannot. */
const canDo = (given: Given) =>
  textAt(given, "teamId") === undefined
    ? "can change or SILENCE alarms"
    : "can change, delay or SILENCE alarms";

/** What follows for alarms from the policies among `things` standing as they do. */
const follows = (things: readonly Switch[], { given, most }: Call) => {
  const isShort = most < ROOM;
  const policies = things.filter(isPolicy);
  return [
    policies.some(({ isOn }) => isOn) &&
      (isShort
        ? "policies ON can SILENCE"
        : `a policy that is ON ${canDo(given)}`),
    policies.some(({ isOn }) => !isOn) &&
      (isShort
        ? "policies OFF hold none back"
        : "a policy that is OFF holds no alarm back"),
  ].filter((part) => part !== false);
};

/**
 * What can follow once `things` are no longer switched. Atlassian does not say whether each goes
 * back to how it was, and one that has not begun switched nothing yet, so nothing here is a fact.
 */
const undone = (things: readonly Switch[], call: Call) => {
  const sources = things.filter((each) => !isPolicy(each));
  return [
    sources.some(({ isOn }) => !isOn) &&
      (call.most < ROOM
        ? "alarms may come"
        : "alarms may come from what was OFF"),
    sources.some(({ isOn }) => isOn) && "what was ON may bring no alarms",
    things.some((each) => isPolicy(each) && each.isOn) &&
      "what was ON may hold none back",
    ...follows(
      things.flatMap((each) =>
        isPolicy(each) && !each.isOn ? [{ ...each, isOn: true }] : []
      ),
      call
    ),
  ].filter((part) => part !== false);
};

/** What follows once it has ended. */
export const onceOver = (call: Call) =>
  undone(nowOf(call.given), call).join(", ") || "nothing changes";

/** What a maintenance that never comes leaves as it is: the policies it would have switched off. */
export const policiesStay = ({ given, most }: Call) => {
  if (!nowOf(given).some((each) => isPolicy(each) && !each.isOn)) {
    return "";
  }
  return most < WORDS
    ? ", and policies that stay ON can SILENCE"
    : `, and a policy that stays ON ${canDo(given)}`;
};
/** Why one that runs is not deleted, where the line has room for it; the README says it too. */
export const onlyEnded = ({ most }: Call) =>
  most < WORDS ? "" : ". One that runs now can only be ended";

/** Ahead of a line whose maintenance switches off what alarms come through. */
export const silencing = ({ given }: Call) =>
  nextOf(given).some((each) => !isPolicy(each) && !each.isOn)
    ? "SILENCES WHAT IS OFF. "
    : "";
/** What follows from its policies, at the end of what the line says it does. */
export const policiesDo = (call: Call) =>
  follows(nextOf(call.given), call)
    .map((said) => `; ${said}`)
    .join("");

/** What a change makes of what it switches now: kept, or replaced, with what follows from that. */
export const becomes = (call: Call) => {
  if (valueAt(call.given, "body", "rules") === undefined) {
    return `now ${switches(call)}${policiesDo(call)}`;
  }
  const next = follows(nextOf(call.given), call);
  const dropped = undone(droppedBy(call.given), call);
  return [
    `instead of ${switches(call)}${dropped.length === 0 ? "" : `, so ${dropped.join(", ")}`}`,
    // Said once, whether it follows from what is dropped or from the new list.
    ...next.filter((said) => !dropped.includes(said)),
  ].join("; ");
};

/** What a call has a maintenance do to each integration, sync or policy, by its name. */
export const switched: Show = (value, call) => {
  const each: readonly Schema.Json[] = isList(value) ? value : [];
  const parties = partiesOf(
    each.map((rule) => valueAt(rule, "entity") ?? null),
    call.names("whom")
  );
  const which = parties && partiesSaid(parties, call.most);
  return eachOf(value, (rule, place) => {
    const state = textAt(rule, "state");
    return isRecord(rule) &&
      hasOnly(rule, ["entity", "state"]) &&
      (state === OFF || state === ON)
      ? after(state === OFF ? "OFF " : "ON ", which?.[place])
      : undefined;
  })?.join(", ");
};
