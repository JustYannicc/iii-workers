// What an action acts on, wherever the call says it: in its target, in a device its data names, or in
// the states scene.apply sets. A question names all of it, and what it cannot name is refused.
import { Effect, Schema } from "effect";

import type { callAction } from "../contracts/act.ts";
import { Refused } from "../contracts/errors.ts";
import { text, textsOf } from "../model.ts";
import { join, splitTarget } from "../router.ts";
import { refuseWithheld } from "../withheld.ts";
import { backendFor, reachOf } from "./home.ts";

type ActionInput = typeof callAction.input.Type;

// Backends read these in an action's data as targets too; here a target is in `target` alone,
// where the sensitive check sees it.
const TARGET_KEYS = [
  "entity_id",
  "device_id",
  "area_id",
  "floor_id",
  "label_id",
];

export const refuseTargetsInData = (
  input: ActionInput,
  allowed: readonly string[] = []
) => {
  const found = TARGET_KEYS.filter(
    (key) => input.data?.[key] !== undefined && !allowed.includes(key)
  );
  return found.length === 0
    ? Effect.void
    : Effect.fail(
        new Refused({
          reason: `${found.join(", ")} in data: name what it acts on in target (entities, devices, areas)`,
        })
      );
};

/** Why a call's backends do not fit together, if they do not. */
const mixedIn = ({ action, backend, target }: ActionInput) => {
  const backends = [...splitTarget(target).keys()];
  // Each backend would read the ids in the data as its own, and add a player nobody named.
  if (action === "media_player.join" && backends.length > 1) {
    return "players of different backends cannot be grouped";
  }
  if (action === "scene.apply" && backends.length > 0) {
    return "scene.apply takes no target: what it sets is in entities";
  }
  return backend !== undefined && backends.some((name) => name !== backend)
    ? `the target is not on ${backend}: leave backend out, the target says it`
    : undefined;
};

/** Refuses a call that names one backend and would run on another. */
export const refuseMixedBackends = (input: ActionInput) => {
  const reason = mixedIn(input);
  return reason === undefined
    ? Effect.void
    : Effect.fail(new Refused({ reason }));
};

/**
 * What a call that needs a person is judged on. Some actions take their device in the data alone
 * (an appliance's programme), so a device there counts as the target, where the call names no other;
 * any other target in the data is refused, since the question would not name what it reaches.
 */
export const askedTargetOf = (input: ActionInput) =>
  Effect.gen(function* asked() {
    yield* refuseMixedBackends(input);
    const device = input.data?.device_id;
    if (device === undefined || input.target !== undefined) {
      yield* refuseTargetsInData(input);
      return input.target;
    }
    yield* refuseTargetsInData(input, ["device_id"]);
    const one = text(device);
    const ids = one === null ? textsOf(device) : [one];
    if (ids.length === 0) {
      return yield* new Refused({
        reason: "device_id in data is no device id",
      });
    }
    const backend = yield* backendFor(input.backend);
    return { devices: ids.map((id) => join(backend, id)) };
  });

const isStates = Schema.is(Schema.Record(Schema.String, Schema.Json));
const ENTITY = /^[a-z0-9_]+\.[a-z0-9_]+$/u;

export type Applied = ReadonlyMap<string, Schema.Json>;

/** What scene.apply sets, by layer id, each with its state; nothing for any other action. */
export const appliedOf = (input: ActionInput) =>
  Effect.gen(function* states() {
    const given = input.data?.entities;
    if (input.action !== "scene.apply" || given === undefined) {
      return new Map<string, Schema.Json>();
    }
    if (!isStates(given)) {
      return yield* new Refused({
        reason: "entities is a map: each entity's id with its state",
      });
    }
    // As Home Assistant reads them: any case, padded.
    const set = Object.entries(given).map(
      ([id, state]) => [id.trim().toLowerCase(), state] as const
    );
    if (set.some(([id]) => !ENTITY.test(id))) {
      return yield* new Refused({ reason: "entities holds no entity id" });
    }
    // A group's state goes to whatever it holds, which its own line would not say.
    if (set.some(([id]) => id.startsWith("group."))) {
      return yield* new Refused({
        reason:
          "a group in entities: name the entities it holds, each with its state",
      });
    }
    const backend = yield* backendFor(input.backend);
    const applied = new Map(
      set.map(([id, state]) => [join(backend, id), state] as const)
    );
    yield* refuseWithheld([...applied.keys()]);
    return applied;
  });

/** The facts of what scene.apply sets, which its own reach does not report: it names no target. */
export const reachApplied = (applied: Applied) =>
  applied.size === 0
    ? Effect.succeed([])
    : reachOf("homeassistant.turn_on", { entities: [...applied.keys()] }).pipe(
        Effect.map((answers) =>
          // Judged and named only: act is sent the call's own target.
          answers.flatMap(({ entities }) =>
            entities.map((entity) => ({ ...entity, targeted: false }))
          )
        )
      );
