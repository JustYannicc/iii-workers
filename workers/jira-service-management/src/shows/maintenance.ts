// What a maintenance does while it runs. An integration or a sync that is off brings no alarms. A
// policy is the other way round: one that works can hold alarms back, so one that is off lets them
// through. Each stands with its kind and with ON or OFF, and the line says which of these follows.
import { listAt, textAt, textsAt, valueAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import type { Schema } from "effect";

import { partiesOf, partiesSaid } from "./ops.ts";
import { after, eachOf, hasOnly, isList, isRecord } from "./parts.ts";

/** One thing a maintenance switches, as far as what follows depends on it. */
interface Switch {
  readonly isOn: boolean;
  readonly isPolicy: boolean;
}

const POLICY = "policy";
const ON = "enabled";
const OFF = "disabled";

/** How a name says one: `OFF policy Quiet hours`. */
export const switchName = (state: string, kind: string, name: string) =>
  state === ON || state === OFF
    ? `${state === ON ? "ON" : "OFF"} ${kind} ${name}`
    : undefined;
const SAID = /^(?<state>ON|OFF) (?<kind>\w+) (?<name>.*)$/su;

const nowOf = (given: Given) =>
  textsAt(given, "names", "now").flatMap((name) => {
    const { kind, state } = SAID.exec(name)?.groups ?? {};
    return kind === undefined
      ? []
      : [{ isOn: state === "ON", isPolicy: kind === POLICY }];
  });
const rulesOf = (given: Given): readonly Switch[] =>
  listAt(given, "body", "rules").map((rule) => ({
    isOn: textAt(rule, "state") === ON,
    isPolicy: textAt(rule, "entity", "type") === POLICY,
  }));

/** Why a call whose `names.now` leaves out what follows from it is refused before anyone is asked. */
export const nowUnclear = (given: Given) =>
  textsAt(given, "names", "now").every((name) => SAID.test(name))
    ? undefined
    : "names.now has to say ON or OFF, the kind and the name of each, as in: OFF policy Quiet hours";

/** What the maintenance switches now, by the names the call carries. */
export const switches = ({ names }: Pick<LineOf<"now">, "names">) =>
  names("now")
    .map((said) => {
      const { kind, name, state } = SAID.exec(said)?.groups ?? {};
      return name === undefined
        ? whole(said)
        : `${state} ${kind} ${whole(name)}`;
    })
    .join(", ") || "nothing";

/** Below this much room for each text, what follows is said in fewer words. */
const ROOM = 24;
/** What follows for alarms from each of `things` standing as it does. */
const follows = (things: readonly Switch[], most: number) => {
  const isShort = most < ROOM;
  return [
    things.some(({ isOn, isPolicy }) => isPolicy && isOn) &&
      (isShort
        ? "policies ON can SILENCE"
        : "a policy that is ON can change, delay or SILENCE alarms"),
    things.some(({ isOn, isPolicy }) => isPolicy && !isOn) &&
      (isShort
        ? "policies OFF hold none back"
        : "a policy that is OFF holds no alarm back"),
  ].filter((part) => part !== false);
};

type Call = Pick<LineOf<string>, "given" | "most">;

/** Once it has ended: each of them the other way round. */
export const onceOver = ({ given, most }: Call) => {
  const now = nowOf(given);
  const back = now.map(({ isOn, isPolicy }) => ({ isOn: !isOn, isPolicy }));
  const after_ = [
    now.some(({ isOn, isPolicy }) => !isPolicy && !isOn) &&
      "the alarms of what was off come again",
    ...follows(back, most),
  ].filter((part) => part !== false);
  return after_.length === 0 ? "nothing changes" : after_.join(", ");
};

/** What a maintenance that never comes leaves as it is: the policies it would have switched off. */
export const policiesStay = ({ given }: Call) =>
  nowOf(given).some(({ isOn, isPolicy }) => isPolicy && !isOn)
    ? ", and a policy that stays ON can change, delay or SILENCE alarms"
    : "";

/** What a maintenance does once it is as the call has it. */
const madeOf = (given: Given) =>
  valueAt(given, "body", "rules") === undefined ? nowOf(given) : rulesOf(given);

/** Ahead of a line whose maintenance switches off what alarms come through. */
export const silencing = ({ given }: Call) =>
  madeOf(given).some(({ isOn, isPolicy }) => !isPolicy && !isOn)
    ? "SILENCES WHAT IS OFF. "
    : "";
/** What follows from its policies, at the end of what the line says it does. */
export const policiesDo = ({ given, most }: Call) =>
  follows(madeOf(given), most)
    .map((said) => `; ${said}`)
    .join("");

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
