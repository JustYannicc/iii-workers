// The words a person allows for one whole call. A temperature change of heaters alone says each
// setpoint before and after, read from the setpoint, never from the room or tank sensor; every other
// call is worded in question.ts.
import { Effect } from "effect";
import { shownInFull } from "person-approval";

import type { callAction } from "../contracts/act.ts";
import { Refused } from "../contracts/errors.ts";
import { numberOf } from "../model.ts";
import {
  askedFor,
  changeOf,
  changesSetpoint,
  degrees,
  questionOf,
} from "../question.ts";
import type { Reach } from "../question.ts";
import { actsOn, HEATERS } from "../sensitive.ts";
import type { Judged } from "../sensitive.ts";
import { settings } from "../settings.ts";
import { isWithheld } from "../withheld.ts";
import { statesById } from "./home.ts";

type ActionInput = typeof callAction.input.Type;

// Share the ID prefix and the new setpoint when names and areas would overflow the card.
// Preserve every distinguishing part of each ID and every other argument.
const compactQuestion = (
  input: ActionInput,
  heaters: readonly Judged[],
  before: Reach["setpoint"],
  rest: string
) => {
  const [first] = heaters;
  if (
    !first ||
    first.unit === null ||
    !heaters.every(({ unit }) => unit === first.unit) ||
    numberOf(input.data?.temperature) === null ||
    Object.keys(input.data ?? {}).length !== 1
  ) {
    return;
  }
  const prefix = first.id.slice(0, first.id.indexOf(".") + 1);
  const common = heaters.every(({ id }) => id.startsWith(prefix)) ? prefix : "";
  const current = heaters.map(
    ({ id, unit }) =>
      `${id.slice(common.length)} ${degrees(before(id, "temperature"), unit)}`
  );
  return `${rest} ${first.unit}? From ${common}[${current.join(", ")}]`;
};

/** What a temperature change of heaters alone asks, where it fits the card. */
const temperatureQuestion = (
  input: ActionInput,
  heaters: readonly Judged[],
  { setpoint }: Reach
) => {
  // Avoid repeating all the names on the approval card. Keep the exact action and data.
  const others = (input.target?.entities ?? []).filter(
    (id) => !heaters.some((heater) => heater.id === id)
  );
  const rest = askedFor(input, others);
  const changes = heaters.map((heater) => changeOf(input, setpoint, heater));
  const question = `Change ${changes.join(", ")}? ${rest}`;
  if (shownInFull(question)) {
    return question;
  }
  const compact = compactQuestion(input, heaters, setpoint, rest);
  return compact !== undefined && shownInFull(compact) ? compact : undefined;
};

export const approvalWords = (input: ActionInput, reached: readonly Judged[]) =>
  Effect.gen(function* describe() {
    const { sensitive, withheld } = yield* settings.get;
    const isHidden = (id: string) => isWithheld(withheld, id);
    const heaters = reached.filter(({ kind }) => HEATERS.has(kind));
    const setsTemperature = heaters.some(({ kind }) =>
      changesSetpoint(input, kind)
    );
    const isScene = reached.some(({ kind }) => kind === "scene");
    // A caller can name a room without knowing what is in it: a hidden heater is never read.
    const read = heaters.flatMap(({ id }) => (isHidden(id) ? [] : [id]));
    // A number may be a temperature, which only its unit says.
    const numbers =
      input.action === "number.set_value"
        ? reached.flatMap(({ id, kind }) =>
            kind === "number" && !isHidden(id) ? [id] : []
          )
        : [];
    const wanted = [...(setsTemperature || isScene ? read : []), ...numbers];
    const states = wanted.length > 0 ? yield* statesById(wanted) : [];
    const byId = new Map(states.map((state) => [state.entity, state]));
    const reach: Reach = {
      held: (id) => {
        const state = byId.get(id);
        const value = Number(state?.state);
        return state === undefined
          ? undefined
          : { unit: state.unit, value: Number.isFinite(value) ? value : null };
      },
      reached,
      sensitive,
      setpoint: (id, key) => numberOf(byId.get(id)?.attributes[key]),
      withheld: isHidden,
    };
    const heatersAlone =
      setsTemperature &&
      read.length === heaters.length &&
      reached.every(
        ({ kind }) =>
          changesSetpoint(input, kind) || !actsOn(input.action, kind)
      );
    const words = heatersAlone
      ? temperatureQuestion(input, heaters, reach)
      : questionOf(input, reach);
    return (
      words ??
      (yield* new Refused({
        reason:
          "The question names every heater, lock, door, camera and the like, and there are too many for the approval card. Ask for fewer devices or use shorter targets.",
      }))
    );
  });
