// The approval describes one whole call. Read the setpoint, not the room or tank sensor.
import { Effect } from "effect";
import { shownInFull } from "person-approval";

import type { callAction } from "../contracts/act.ts";
import { Refused } from "../contracts/errors.ts";
import { withOutcome } from "../machine-actions.ts";
import { numberOf } from "../model.ts";
import type { Judged } from "../sensitive.ts";
import { withheldNow } from "../withheld.ts";
import { statesById } from "./home.ts";

type ActionInput = typeof callAction.input.Type;

/** An entity as the person knows it: its name and area beside its id, which stays the binding part. */
const known = (reached: readonly Judged[]) => (id: string) => {
  const entity = reached.find((each) => each.id === id);
  if (entity === undefined) {
    return id;
  }
  const name =
    entity.name === entity.entity
      ? entity.deviceName
      : (entity.name ?? entity.deviceName);
  const facts = [
    ...(name === null ? [] : [name]),
    ...(entity.area === null ? [] : [`in ${entity.area}`]),
  ];
  return facts.length === 0 ? id : `${id} (${facts.join(", ")})`;
};

/**
 * What a call does, in the words a person allows: the action, what it acts on (with each entity's
 * name and area, as its backend reported them when asked), and the data.
 */
const wordsOf = (
  input: ActionInput,
  reached: readonly Judged[],
  described = new Set<string>()
) => {
  const on = [
    ...(input.target?.entities ?? [])
      .filter((id) => !described.has(id))
      .map(known(reached)),
    ...(input.target?.devices ?? []).map((id) => `device ${id}`),
    ...(input.target?.areas ?? []).map((id) => `everything in ${id}`),
  ];
  const data = Object.entries(input.data ?? {}).map(
    ([key, value]) => `${key} ${JSON.stringify(value)}`
  );
  return [
    input.action,
    on.length === 0 ? "" : ` on ${on.join(", ")}`,
    input.backend === undefined ? "" : ` (backend ${input.backend})`,
    data.length === 0 ? "" : `, with ${data.join(", ")}`,
  ].join("");
};

const SETPOINTS = new Map([
  ["temperature", ""],
  ["target_temp_low", "low "],
  ["target_temp_high", "high "],
]);

const degrees = (value: number | null, unit: string | null) =>
  value === null ? "unknown" : `${value} ${unit ?? "(unit unknown)"}`;

// Share the ID prefix and the new setpoint when names and areas would overflow the card.
// Preserve every distinguishing part of each ID and every other argument.
const compactQuestion = (
  input: ActionInput,
  heaters: readonly Judged[],
  before: (id: string, key: string) => number | null,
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

export const approvalWords = (input: ActionInput, reached: readonly Judged[]) =>
  Effect.gen(function* describe() {
    const heaters = reached.filter(
      ({ kind }) =>
        (kind === "climate" || kind === "water_heater") &&
        input.action === `${kind}.set_temperature`
    );
    const keys = [...SETPOINTS].filter(
      ([key]) => input.data?.[key] !== undefined
    );
    if (heaters.length === 0 || keys.length === 0) {
      return withOutcome(input.action, wordsOf(input, reached));
    }
    const withheld = yield* withheldNow;
    const ids = heaters.map(({ id }) => id);
    // A caller can name a room without knowing what is in it. Keep that boundary in the quote.
    if (ids.some(withheld)) {
      return wordsOf(input, []);
    }
    const states = new Map(
      (yield* statesById(ids)).map((state) => [state.entity, state])
    );
    const previous = (id: string, key: string) =>
      numberOf(states.get(id)?.attributes[key]);
    const changes = heaters.map(({ id, unit }) => {
      const values = keys.map(([key, label]) => {
        const before = degrees(previous(id, key), unit);
        const after = degrees(numberOf(input.data?.[key]), unit);
        return `${label}from ${before} to ${after}`;
      });
      return `${known(reached)(id)} ${values.join(", ")}`;
    });
    // Avoid repeating all the names on the approval card. Keep the exact action and data.
    const rest = wordsOf(input, reached, new Set(ids));
    const question = `Change ${changes.join(", ")}? ${rest}`;
    if (shownInFull(question)) {
      return question;
    }
    const compact = compactQuestion(input, heaters, previous, rest);
    if (compact !== undefined && shownInFull(compact)) {
      return compact;
    }
    return yield* new Refused({
      reason:
        "The temperature question does not fit the approval card. Ask for fewer devices or use shorter targets.",
    });
  });
