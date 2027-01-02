// The router: the layer finds its backends by id in the engine's function list, as iii's judge
// finds its providers, keeps those that serve its contract, and turns layer ids
// (`<backend>:<id>`) into the backend's own and back.
import { Duration, Effect, Schema } from "effect";
import type { Types } from "effect";
import { call, defineFunction, neverLanded } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { Refused } from "./contracts/errors.ts";
import {
  BackendFailed,
  MAY_HAVE_HAPPENED,
  NotFound,
  Unavailable,
} from "./contracts/errors.ts";
import {
  CONTRACT,
  parseProviderId,
  providerContracts,
} from "./contracts/provider.ts";
import type {
  LocalTarget,
  Operation,
  ProviderContracts,
} from "./contracts/provider.ts";
import type { Change, Device, State, Target } from "./contracts/shapes.ts";
import { HomeMachine } from "./machine.ts";
import { settings } from "./settings.ts";

export const listFunctions = defineFunction({
  description: "The functions on the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({
    include_internal: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

/** Every worker on the engine that serves the backend contract, and the operations it serves. */
export const offered = call(listFunctions, { include_internal: true }).pipe(
  Effect.map(({ functions }) => {
    const byBackend = new Map<string, Set<Operation>>();
    for (const { function_id } of functions) {
      const parsed = parseProviderId(function_id);
      if (parsed !== undefined) {
        const operations =
          byBackend.get(parsed.backend) ?? new Set<Operation>();
        operations.add(parsed.operation);
        byBackend.set(parsed.backend, operations);
      }
    }
    return byBackend;
  }),
  Effect.mapError(
    () =>
      new Unavailable({ reason: "The engine could not list home backends." })
  )
);

/** What one backend says about itself, or why it cannot be used. */
export interface BackendInfo {
  readonly backend: string;
  readonly connected: boolean;
  readonly contract: number | null;
  readonly entities: number;
  readonly reason: string | null;
  readonly usable: boolean;
  readonly version: string | null;
}

export type BackendFailure = Unavailable | NotFound | Refused | BackendFailed;

/** What a failure says, for a caller's `problems`: its fields, which its message leaves out. */
export const detailOf = (failure: BackendFailure) => {
  switch (failure._tag) {
    case "NotFound": {
      return `no ${failure.kind} ${failure.id}`;
    }
    case "BackendFailed": {
      return `${failure.code}: ${failure.reason}`;
    }
    case "Refused":
    case "Unavailable": {
      return failure.reason;
    }
    default: {
      return "";
    }
  }
};

/** What one of a backend's operations takes, to fill in a field at a time. */
export type InputOf<O extends keyof ProviderContracts> = Types.Mutable<
  ProviderContracts[O]["input"]["Type"]
>;

/** A failure a backend reports, as the layer's own; a call that failed as Unavailable. */
const asLayerFailure =
  (backend: string) =>
  (failure: BackendFailure | CallFailed): BackendFailure => {
    // What the backend did not find, under the layer's id for it.
    if (failure instanceof NotFound) {
      return failure.kind === "action" || failure.kind === "backend"
        ? failure
        : new NotFound({ id: `${backend}:${failure.id}`, kind: failure.kind });
    }
    if (failure._tag === "CallFailed") {
      return new Unavailable({ reason: `${backend}: ${failure.message}` });
    }
    return failure;
  };

/** Calls one backend's operation with the timeout setting, its failures as the layer's. */
export const ask = <A, E extends BackendFailure | CallFailed, R>(
  backend: string,
  run: (contracts: ProviderContracts) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* askBackend() {
    const { timeoutSeconds } = yield* settings.get;
    return yield* run(providerContracts(backend)).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(timeoutSeconds),
        orElse: () =>
          Effect.fail(
            new Unavailable({
              reason: `${backend} did not answer within ${timeoutSeconds} seconds`,
            })
          ),
      }),
      Effect.mapError(asLayerFailure(backend))
    );
  });

/** How a call ends that was refused before the backend's function ran. */
const NOT_RUN = new Set([
  "denied",
  "held",
  "invalid_input",
  "rules_unavailable",
]);

/**
 * Has one backend act. The timeout setting is each try's own (a call that did not start is made
 * again), so none is cut off from outside and acts after it was said to have failed. A failure says
 * whether something may have happened.
 */
export const askToAct = (
  backend: string,
  input: ProviderContracts["act"]["input"]["Type"]
) =>
  Effect.gen(function* actThrough() {
    const { timeoutSeconds } = yield* settings.get;
    const { act } = providerContracts(backend);
    return yield* call(act, input, {
      timeout: Duration.seconds(timeoutSeconds),
    }).pipe(
      Effect.mapError((failure) =>
        failure._tag !== "CallFailed" ||
        neverLanded(failure, act) ||
        NOT_RUN.has(failure.code)
          ? asLayerFailure(backend)(failure)
          : new Unavailable({
              reason: `${backend} ${failure.code === "TIMEOUT" ? `did not answer within ${timeoutSeconds} seconds` : `failed: ${failure.message}`}; ${MAY_HAVE_HAPPENED}`,
            })
      )
    );
  });

/** Every backend with what it says about itself; one the machine does not name is never asked. */
const discover = Effect.gen(function* listBackends() {
  const byBackend = yield* offered;
  const { backends: named } = yield* HomeMachine;
  return yield* Effect.forEach(
    [...byBackend.keys()].toSorted(),
    (backend) =>
      named.includes(backend)
        ? asked(backend)
        : Effect.succeed<BackendInfo>({
            backend,
            connected: false,
            contract: null,
            entities: 0,
            reason:
              "serves the backend contract, but HOME_BACKENDS does not name it",
            usable: false,
            version: null,
          }),
    { concurrency: "unbounded" }
  );
});

/** What a backend the machine names says about itself, or why it cannot be used. */
const asked = (backend: string) =>
  ask(backend, (contracts) => call(contracts.info, {})).pipe(
    Effect.map((info): BackendInfo => ({
      backend,
      connected: info.connected,
      contract: info.contract,
      entities: info.entities,
      reason:
        info.contract === CONTRACT
          ? info.reason
          : `serves contract ${info.contract}; this layer speaks ${CONTRACT}`,
      usable: info.contract === CONTRACT && info.connected,
      version: info.version,
    })),
    Effect.catch(unusable(backend))
  );

/** A backend that could not say what it is, with why. */
const unusable =
  (backend: string) =>
  (error: Unavailable | NotFound | Refused | BackendFailed) =>
    Effect.succeed<BackendInfo>({
      backend,
      connected: false,
      contract: null,
      entities: 0,
      reason: detailOf(error),
      usable: false,
      version: null,
    });

// What the backends said, for a moment: one call that resolves several ids, judges, acts and
// reads back asks the engine and each backend once, not at every step. Kept per settings value,
// which is one per running worker (and a new one after a change of settings).
const seen = new WeakMap<
  object,
  { at: number; value: readonly BackendInfo[] }
>();
const FRESH_MS = 1000;

/** Every backend with what it says about itself, as of at most a second ago. */
export const backends = Effect.gen(function* recentBackends() {
  const key = yield* settings.get;
  const last = seen.get(key);
  if (last !== undefined && Date.now() - last.at < FRESH_MS) {
    return last.value;
  }
  const value = yield* discover;
  seen.set(key, { at: Date.now(), value });
  return value;
});

/** The backends the layer uses: on its contract and connected. */
export const usable = backends.pipe(
  Effect.map((all) =>
    all.filter((each) => each.usable).map((each) => each.backend)
  )
);

/** The backend of a layer id and the backend's own id. */
export const split = (id: string): { backend: string; local: string } => {
  const at = id.indexOf(":");
  // No backend named: an id no backend holds, which every lookup refuses as NotFound.
  return at <= 0
    ? { backend: "", local: id }
    : { backend: id.slice(0, at), local: id.slice(at + 1) };
};

export const join = (backend: string, local: string) => `${backend}:${local}`;

const joinOrNull = (backend: string, local: string | null) =>
  local === null ? null : join(backend, local);

/** Configured workers absent from discovery cannot answer any part of a list. */
export const missingBackends = (all: readonly BackendInfo[]) =>
  Effect.gen(function* missingBackendsRun() {
    const { backends: named } = yield* HomeMachine;
    return [...new Set(named)].flatMap((backend) =>
      all.some((info) => info.backend === backend)
        ? []
        : [{ backend, reason: "The backend worker is not running." }]
    );
  });

export const missingTarget = (
  backend: string,
  id: string,
  kind: NotFound["kind"]
) =>
  Effect.gen(function* missingTargetRun() {
    const { backends: named } = yield* HomeMachine;
    if (named.includes(backend)) {
      const info = (yield* backends).find((row) => row.backend === backend);
      if (
        info === undefined ||
        info.contract === null ||
        (info.contract === CONTRACT && !info.connected)
      ) {
        return yield* new Unavailable({
          reason: `${backend} is not connected. Check smart-home::backends::list.`,
        });
      }
    }
    return yield* new NotFound({ id, kind });
  });

/** The backend that holds a layer id, refused when no usable backend does. */
export const backendOf = (
  id: string,
  kind: NotFound["kind"],
  known?: readonly string[]
) =>
  Effect.gen(function* owner() {
    const { backend, local } = split(id);
    // A caller resolving many ids passes the backends once; one id looks them up.
    const usableNow = known ?? (yield* usable);
    if (!usableNow.includes(backend)) {
      return yield* missingTarget(backend, id, kind);
    }
    return { backend, local };
  });

/** A layer target split by backend, each part in the backend's own ids. */
export const splitTarget = (target: Target | undefined) => {
  const parts = new Map<
    string,
    { areas: string[]; devices: string[]; entities: string[] }
  >();
  const add = (
    key: "areas" | "devices" | "entities",
    ids: readonly string[] | undefined
  ) => {
    for (const id of ids ?? []) {
      const { backend, local } = split(id);
      const part = parts.get(backend) ?? {
        areas: [],
        devices: [],
        entities: [],
      };
      part[key].push(local);
      parts.set(backend, part);
    }
  };
  add("areas", target?.areas);
  add("devices", target?.devices);
  add("entities", target?.entities);
  return new Map(
    [...parts].map(([backend, part]) => [backend, nonEmpty(part)])
  );
};

/** A part of a target with only the lists that name something. */
const nonEmpty = (part: {
  readonly areas: readonly string[];
  readonly devices: readonly string[];
  readonly entities: readonly string[];
}) => {
  const target: Types.Mutable<LocalTarget> = {};
  if (part.areas.length > 0) {
    target.areas = part.areas;
  }
  if (part.devices.length > 0) {
    target.devices = part.devices;
  }
  if (part.entities.length > 0) {
    target.entities = part.entities;
  }
  return target;
};

/** A backend's state in layer ids. */
export const stateIn = <S extends State>(backend: string, state: S): S => ({
  ...state,
  area: joinOrNull(backend, state.area),
  device: joinOrNull(backend, state.device),
  entity: join(backend, state.entity),
});

export const changeIn = (backend: string, change: Change): Change =>
  stateIn(backend, change);

export const deviceIn = (backend: string, device: Device): Device => ({
  ...device,
  area: joinOrNull(backend, device.area),
  entities: device.entities.map((entity) => join(backend, entity)),
  id: join(backend, device.id),
  parent: joinOrNull(backend, device.parent),
  via: joinOrNull(backend, device.via),
});

/**
 * Every page of a backend's list, read to the end, up to the readLimit setting. A backend such as
 * Home Assistant answers its states whole, so the layer filters and pages what it read; past the
 * limit, or on a page that adds nothing yet names a next one, the backend fails instead of the
 * layer holding without bound.
 */
export const allPages = <A, R>(
  backend: string,
  page: (
    cursor: string | undefined
  ) => Effect.Effect<
    { items: readonly A[]; next: string | null },
    Unavailable | NotFound | Refused | BackendFailed,
    R
  >
) =>
  Effect.gen(function* readAll() {
    const { readLimit } = yield* settings.get;
    const items: A[] = [];
    let cursor: string | undefined;
    for (;;) {
      const { items: more, next } = yield* page(cursor);
      items.push(...more);
      if (items.length > readLimit) {
        return yield* new BackendFailed({
          backend,
          code: "too_many",
          reason: `holds more than ${readLimit} (the readLimit setting); narrow the call, or raise the setting`,
        });
      }
      if (next === null) {
        return items;
      }
      if (more.length === 0) {
        return yield* new BackendFailed({
          backend,
          code: "empty_page",
          reason: "answered an empty page that names a next one",
        });
      }
      cursor = next;
    }
  });

/** One page of a list held in full: the cursor is an offset. */
export const pageOf = <A>(
  items: readonly A[],
  cursor: string | undefined,
  limit: number | undefined
) => {
  const start = Math.max(0, Math.trunc(Number(cursor ?? "0")) || 0);
  const end = start + (limit ?? 100);
  return {
    next_cursor: end < items.length ? String(end) : null,
    page: items.slice(start, end),
  };
};

/** Asks every usable backend, answering what each gave and a problem for each that failed. */
export const fanOut = <A, R>(
  run: (
    backend: string
  ) => Effect.Effect<A, Unavailable | NotFound | Refused | BackendFailed, R>
) =>
  Effect.gen(function* everyBackend() {
    const listed = yield* Effect.result(backends);
    if (listed._tag === "Failure") {
      // The engine could not say which backends there are: say so, not an empty home.
      const none: { backend: string; value: A }[] = [];
      return {
        problems: [{ backend: "engine", reason: detailOf(listed.failure) }],
        results: none,
      };
    }
    const all = listed.success;
    const problems = all
      .filter((each) => !each.usable)
      .map((each) => ({
        backend: each.backend,
        reason: each.reason ?? "not usable",
      }));
    problems.push(...(yield* missingBackends(all)));
    const outcomes = yield* Effect.forEach(
      all.filter((each) => each.usable).map((each) => each.backend),
      (backend) =>
        run(backend).pipe(
          Effect.map((value) => ({ backend, value }) as const),
          Effect.catch(
            (error: Unavailable | NotFound | Refused | BackendFailed) =>
              Effect.succeed({ backend, problem: detailOf(error) } as const)
          )
        ),
      { concurrency: "unbounded" }
    );
    const results: { backend: string; value: A }[] = [];
    for (const outcome of outcomes) {
      if ("problem" in outcome) {
        problems.push({ backend: outcome.backend, reason: outcome.problem });
      } else {
        results.push(outcome);
      }
    }
    return { problems, results };
  });
