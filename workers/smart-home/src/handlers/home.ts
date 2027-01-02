// What every handler asks of the backends: states, areas, devices, judging and running an action.
import { Effect } from "effect";
import type { Schema } from "effect";
import { call } from "iii-effect";

import {
  BackendFailed,
  NotFound,
  Refused,
  Unavailable,
} from "../contracts/errors.ts";
import type { LocalTarget } from "../contracts/provider.ts";
import type { Target } from "../contracts/shapes.ts";
import { whatDataAsks } from "../data-rules.ts";
import { setWhenPresent } from "../model.ts";
import {
  allPages,
  ask,
  askToAct,
  backendOf,
  detailOf,
  deviceIn,
  fanOut,
  join,
  missingTarget,
  split,
  splitTarget,
  stateIn,
  usable,
} from "../router.ts";
import type { BackendFailure, InputOf } from "../router.ts";
import { entriesFor, refuseSensitive, whatIsSensitive } from "../sensitive.ts";
import type { Judged } from "../sensitive.ts";
import { settings } from "../settings.ts";
import {
  handedOut,
  isKindWithheld,
  isWithheld,
  withheldNow,
} from "../withheld.ts";

// A home's states in one or two pages; the layer reads them all before it filters.
const PAGE = 5000;

/** An action's data, as a call sends it. */
type ActionData = Readonly<Record<string, Schema.Json>>;

const statesPage = (
  cursor: string | undefined,
  entities: readonly string[] | undefined
) => {
  const input: InputOf<"states"> = { limit: PAGE };
  setWhenPresent(input, "cursor", cursor);
  setWhenPresent(input, "entities", entities);
  return input;
};

const devicePage = (cursor: string | undefined) => {
  const input: InputOf<"devices"> = { limit: PAGE };
  setWhenPresent(input, "cursor", cursor);
  return input;
};

const reachInput = (action: string, target: LocalTarget | undefined) => {
  const input: InputOf<"reach"> = { action };
  setWhenPresent(input, "target", target);
  return input;
};

const actInput = (
  asked: {
    readonly action: string;
    readonly data?: Readonly<Record<string, Schema.Json>> | undefined;
    readonly response?: boolean | undefined;
  },
  target: LocalTarget | undefined
) => {
  const input: InputOf<"act"> = { action: asked.action };
  setWhenPresent(input, "data", asked.data);
  setWhenPresent(input, "response", asked.response);
  setWhenPresent(input, "target", target);
  return input;
};

const noTarget: LocalTarget | undefined = undefined;

/**
 * Every state of one backend that home hands out, in layer ids: a withheld kind's is left out.
 * Every door reads states through here; the judge reads what a call reaches through `reach`.
 */
export const statesOf = (backend: string, entities?: readonly string[]) =>
  allPages(backend, (cursor) =>
    ask(backend, (home) =>
      call(home.states, statesPage(cursor, entities))
    ).pipe(
      Effect.map(({ next_cursor, states }) => ({
        items: states,
        next: next_cursor,
      }))
    )
  ).pipe(
    Effect.map((states) => states.map((state) => stateIn(backend, state))),
    Effect.flatMap(handedOut((state) => state.entity))
  );

/** Every state of every usable backend, and a problem for each that could not answer. */
export const everyState = fanOut((backend) => statesOf(backend)).pipe(
  Effect.map(({ problems, results }) => ({
    problems,
    states: results.flatMap(({ value }) => value),
  }))
);

/** The states of the given layer ids, grouped by backend. */
export const statesById = (ids: readonly string[]) =>
  Effect.gen(function* byId() {
    const byBackend = new Map<string, string[]>();
    const known = yield* usable;
    for (const id of ids) {
      const { backend, local } = yield* backendOf(id, "entity", known);
      byBackend.set(backend, [...(byBackend.get(backend) ?? []), local]);
    }
    const found = yield* Effect.forEach(
      [...byBackend],
      ([backend, locals]) => statesOf(backend, locals),
      { concurrency: "unbounded" }
    );
    return found.flat();
  });

export const stateById = (id: string) =>
  statesById([id]).pipe(
    Effect.flatMap(([state]) =>
      state === undefined
        ? Effect.fail(new NotFound({ id, kind: "entity" }))
        : Effect.succeed(state)
    )
  );

/** Every device of one backend, in layer ids, listing only the entities home hands out. */
export const devicesOf = (backend: string) =>
  allPages(backend, (cursor) =>
    ask(backend, (home) => call(home.devices, devicePage(cursor))).pipe(
      Effect.map(({ devices, next_cursor }) => ({
        items: devices,
        next: next_cursor,
      }))
    )
  ).pipe(
    Effect.map((devices) => devices.map((device) => deviceIn(backend, device))),
    Effect.flatMap((devices) =>
      withheldNow.pipe(
        Effect.map((withheld) =>
          devices.map((device) => ({
            ...device,
            entities: device.entities.filter((entity) => !withheld(entity)),
          }))
        )
      )
    )
  );

export const everyDevice = fanOut(devicesOf).pipe(
  Effect.map(({ problems, results }) => ({
    devices: results.flatMap(({ value }) => value),
    problems,
  }))
);

/** Which backend an action with no target runs on: the one asked for, or the only one. */
export const backendFor = (asked: string | undefined) =>
  Effect.gen(function* which() {
    const known = yield* usable;
    if (asked !== undefined) {
      return known.includes(asked)
        ? asked
        : yield* missingTarget(asked, asked, "backend");
    }
    const [only, ...more] = known;
    if (only === undefined) {
      return yield* new Refused({ reason: "no backend is connected" });
    }
    if (more.length > 0) {
      return yield* new Refused({
        reason: `an action with no target needs backend: one of ${known.join(", ")}`,
      });
    }
    return only;
  });

/** The backends a call runs on, each with its part of the target in its own ids. */
export const partsOf = (
  target: Target | undefined,
  backend: string | undefined
) =>
  Effect.gen(function* parts() {
    const byBackend = splitTarget(target);
    if (byBackend.size === 0) {
      return new Map([[yield* backendFor(backend), noTarget]]);
    }
    const known = yield* usable;
    for (const name of byBackend.keys()) {
      if (!known.includes(name)) {
        return yield* missingTarget(name, name, "backend");
      }
    }
    return new Map<string, Target | undefined>(byBackend);
  });

/** Everything a call reaches, by layer id, with the facts its backend reports. */
export const reachOf = (
  action: string,
  target: Target | undefined,
  backend?: string
) =>
  Effect.gen(function* reach() {
    const parts = yield* partsOf(target, backend);
    const answers = yield* Effect.forEach(
      [...parts],
      ([name, part]) =>
        ask(name, (home) => call(home.reach, reachInput(action, part))).pipe(
          Effect.map(({ entities, nobodyHome }) => ({
            backend: name,
            // An area or a device asked about: it reaches whatever is in it.
            broad:
              (part?.areas?.length ?? 0) + (part?.devices?.length ?? 0) > 0,
            entities: entities.map((entity) => ({
              ...entity,
              // Its area in layer ids, as the trusted setting names it.
              area: entity.area === null ? null : join(name, entity.area),
              id: join(name, entity.entity),
            })),
            nobodyHome,
          }))
        ),
      { concurrency: "unbounded" }
    );
    return answers;
  });

/**
 * Refuses the call when the sensitive setting says anything it reaches could do harm, and
 * answers what it reaches.
 */
export const guardSensitive = (
  action: string,
  target: Target | undefined,
  backend?: string,
  data?: ActionData
) =>
  Effect.gen(function* guard() {
    const { matched, reached } = yield* judge(action, target, backend, data);
    yield* refuseSensitive(matched);
    return reached;
  });

/** What a call reaches and sends, and what of it the sensitive setting matches. */
export const judge = (
  action: string,
  target: Target | undefined,
  backend?: string,
  data?: ActionData
) =>
  Effect.gen(function* judging() {
    const answers = yield* reachOf(action, target, backend);
    const { sensitive, withheld } = yield* settings.get;
    const peopleWithheld = isKindWithheld(withheld, "person");
    const reportedIds = new Set(
      answers.flatMap(({ entities }) => entities.map((entity) => entity.id))
    );
    // A backend reports every entity a call reaches, each one named included; one it left out
    // cannot be judged, so a person decides.
    const unreported = (target?.entities ?? [])
      .filter((id) => !reportedIds.has(id))
      .map((id) => `${id} (not reported by its backend)`);
    // An area or a device its backend reports nothing in may still hold a garage door: what a
    // call reaches there cannot be judged, so a person decides.
    const silent = answers
      .filter(({ broad, entities }) => broad && entities.length === 0)
      .map(
        ({ backend: name }) =>
          `${name}: an area or device its backend reported nothing in`
      );
    // The judge saw everything reached, presence included; what it names to the caller leaves a
    // withheld entity unnamed, while still saying something was matched.
    const said = (matched: string) =>
      reportedIds.has(matched) && isWithheld(withheld, matched)
        ? "an entity home does not hand out"
        : matched;
    return {
      matched: [
        ...new Set(
          [
            ...answers.flatMap(({ entities, nobodyHome }) =>
              whatIsSensitive(
                sensitive,
                action,
                entities,
                peopleWithheld ? "withheld" : nobodyHome
              )
            ),
            ...unreported,
            ...silent,
            ...whatDataAsks(sensitive, action, data, {
              entries: entriesFor(
                sensitive,
                action,
                answers.flatMap(({ entities }) => entities)
              ),
              reached: answers.flatMap(({ entities }) => entities),
              // Entities alone: a device or an area of the same id is something else.
              targetIds: target?.entities ?? [],
            }),
          ].map(said)
        ),
      ],
      reached: answers.flatMap(({ entities }) => entities),
    };
  });

/**
 * What one backend's act is sent: entities named are sent as named; areas and devices become the
 * entities that backend's reach reported as `targeted`, which is what the layer judged. An area
 * resolved again at act could hold what was never judged (a garage door added a moment ago).
 */
export const judgedTarget = (
  name: string,
  part: LocalTarget | undefined,
  reached: readonly Judged[]
): LocalTarget | undefined =>
  part === undefined ||
  (part.areas?.length ?? 0) + (part.devices?.length ?? 0) === 0
    ? part
    : {
        entities: reached.flatMap((each) =>
          each.targeted && split(each.id).backend === name ? [each.entity] : []
        ),
      };

/**
 * A target as what it was judged to reach: unchanged when it names entities only, else the
 * entities its backends reported as `targeted`, in layer ids. What a quote keeps, so the person's
 * allow binds to what was judged when they were asked, not to an area resolved again later.
 */
export const judgedTargetOf = (
  target: Target | undefined,
  reached: readonly Judged[]
): Target | undefined =>
  target === undefined ||
  (target.areas?.length ?? 0) + (target.devices?.length ?? 0) === 0
    ? target
    : {
        entities: reached.flatMap((each) => (each.targeted ? [each.id] : [])),
      };

const afterwards = (ran: string, why: string) =>
  `${ran}; the rest failed: ${why}`;

/** Says which step of a call already ran, where a later one fails. */
export const afterStep =
  (ran: string) =>
  (failure: BackendFailure): BackendFailure => {
    if (failure._tag === "Refused") {
      return new Refused({ reason: afterwards(ran, failure.reason) });
    }
    return failure._tag === "BackendFailed"
      ? new BackendFailed({
          backend: failure.backend,
          code: failure.code,
          reason: afterwards(ran, failure.reason),
        })
      : new Unavailable({ reason: afterwards(ran, detailOf(failure)) });
  };

/**
 * Judges the next step of a call right before it runs, once an earlier one ran: a player may have
 * joined the group meanwhile. What it answers is what that step may act on.
 */
export const judgedAgain = (
  ran: string,
  action: string,
  target: Target,
  data: ActionData
) =>
  guardSensitive(action, target, undefined, data).pipe(
    Effect.mapError((failure) =>
      failure._tag === "Sensitive"
        ? new Refused({
            reason: afterwards(
              ran,
              `it reaches ${failure.matched.join(", ")} by now, so ask with ${failure.use}`
            ),
          })
        : afterStep(ran)(failure)
    )
  );

/** Reads what an action left behind. It ran, so a read that fails must not sound as if it had not. */
export const afterActing = <A, R>(read: Effect.Effect<A, BackendFailure, R>) =>
  read.pipe(
    Effect.mapError(
      (failure) =>
        new Unavailable({
          reason: `it ran, but the state after it could not be read (${detailOf(failure)}): look before trying again`,
        })
    )
  );

/**
 * Runs an action on each backend its target names, on what was judged (`reached`, from the
 * judge); the answer of the last that gave one. A backend whose areas and devices resolved to
 * nothing judged is not asked. Each backend is let finish, and where one ran it and another failed,
 * the failure says so.
 */
export const runAction = (
  input: {
    readonly action: string;
    readonly backend?: string | undefined;
    readonly data?: Readonly<Record<string, Schema.Json>> | undefined;
    readonly response?: boolean | undefined;
    readonly target?: Target | undefined;
  },
  reached: readonly Judged[]
) =>
  Effect.gen(function* run() {
    const parts = yield* partsOf(input.target, input.backend);
    const ends = yield* Effect.forEach(
      [...parts],
      ([name, part]) => {
        const target = judgedTarget(name, part, reached);
        const isAsked = target?.entities?.length !== 0;
        const acting = isAsked
          ? askToAct(name, actInput(input, target))
          : Effect.succeed({ response: null });
        return Effect.result(acting).pipe(
          Effect.map((end) => ({ end, isAsked, name }))
        );
      },
      { concurrency: "unbounded" }
    );
    const failed = ends.flatMap(({ end, name }) =>
      end._tag === "Failure" ? [{ failure: end.failure, name }] : []
    );
    const [first] = failed;
    if (first !== undefined && ends.length === 1) {
      return yield* Effect.fail(first.failure);
    }
    if (first !== undefined) {
      const ran = ends.flatMap(({ end, isAsked, name }) =>
        isAsked && end._tag === "Success" ? [name] : []
      );
      return yield* new Unavailable({
        reason: `${ran.length === 0 ? "" : `it ran on ${ran.join(", ")}, but not surely on the rest: `}${failed.map(({ failure, name }) => `${name}: ${detailOf(failure)}`).join("; ")}`,
      });
    }
    const answers = ends.flatMap(({ end }) =>
      end._tag === "Success" ? [end.success] : []
    );
    return (
      answers
        .map(({ response }) => response)
        .findLast((each) => each !== null) ?? null
    );
  });
