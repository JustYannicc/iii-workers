// The approval describes one whole call. Read the setpoint, not the room or tank sensor.
import { Effect } from "effect";

import type { callAction } from "../contracts/act.ts";
import { numberOf } from "../model.ts";
import type { Judged } from "../sensitive.ts";
import { refuseWithheld } from "../withheld.ts";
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
      return wordsOf(input, reached);
    }
    const ids = heaters.map(({ id }) => id);
    yield* refuseWithheld(ids);
    const states = new Map(
      (yield* statesById(ids)).map((state) => [state.entity, state])
    );
    const changes = heaters.map(({ id, unit }) => {
      const state = states.get(id);
      const values = keys.map(([key, label]) => {
        const before = degrees(numberOf(state?.attributes[key]), unit);
        const after = degrees(numberOf(input.data?.[key]), unit);
        return `${label}from ${before} to ${after}`;
      });
      return `${known(reached)(id)} ${values.join(", ")}`;
    });
    // Avoid repeating all the names on the approval card. Keep the exact action and data.
    const rest = wordsOf(input, reached, new Set(ids));
    return `Change ${changes.join(", ")}? ${rest}`;
  });
