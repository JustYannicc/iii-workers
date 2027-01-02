// Vacuums and mowers; appliances that run programmes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  appliances,
  clean,
  commandVacuum,
  listVacuums,
} from "../contracts/devices.ts";
import { NotFound, Refused } from "../contracts/errors.ts";
import type { Device, State } from "../contracts/shapes.ts";
import { matchesAny, numberOf, text, textsOf } from "../model.ts";
import { backendOf, pageOf, split } from "../router.ts";
import { settings } from "../settings.ts";
import type { Settings } from "../settings.ts";
import {
  afterActing,
  afterStep,
  everyDevice,
  everyState,
  guardSensitive,
  judgedAgain,
  runAction,
  statesOf,
} from "./home.ts";

const CLEAN_AREA = 16_384;

/** The kind of a layer entity id: `<backend>:<kind>.<name>`. */
const kindOf = (id: string) => {
  const { local } = split(id);
  return local.slice(0, local.indexOf("."));
};
const has = (features: number, bit: number) =>
  Math.floor(features / bit) % 2 === 1;
const ROBOTS = new Set(["vacuum", "lawn_mower"]);

/** A number at the start of a state, NaN when there is none: an empty state is not 0. */
const leadingNumber = (value: string) =>
  // oxlint-disable-next-line unicorn/prefer-number-coercion -- Number("") is 0 and Number("42 min") is NaN; a state needs parseFloat's reading.
  Number.parseFloat(value);

const vacuumOf = (states: readonly State[], robot: State) => {
  const siblings =
    robot.device === null
      ? []
      : states.filter((state) => state.device === robot.device);
  const battery =
    numberOf(robot.attributes.battery_level) ??
    leadingNumber(
      siblings.find((state) => state.deviceClass === "battery")?.state ?? "NaN"
    );
  const maps = siblings.filter((state) =>
    ["camera", "image"].includes(state.kind)
  );
  const map = maps.find((state) => state.entity.includes("map")) ?? maps[0];
  const features = numberOf(robot.attributes.supported_features) ?? 0;
  return {
    area: robot.area,
    battery: Number.isFinite(battery) ? battery : null,
    canCleanAreas: robot.kind === "vacuum" && has(features, CLEAN_AREA),
    device: robot.device,
    entity: robot.entity,
    fanSpeed: text(robot.attributes.fan_speed),
    fanSpeeds: textsOf(robot.attributes.fan_speed_list),
    map: map?.entity ?? null,
    name: robot.name,
    state: robot.state,
  };
};

const robot = (entity: string) =>
  Effect.gen(function* find() {
    const { backend } = yield* backendOf(entity, "entity");
    const states = yield* statesOf(backend);
    const found = states.find(
      (candidate) => candidate.entity === entity && ROBOTS.has(candidate.kind)
    );
    if (found === undefined) {
      return yield* new NotFound({ id: entity, kind: "entity" });
    }
    return vacuumOf(states, found);
  });

export const listVacuumsLive = implement(listVacuums, ({ cursor, limit }) =>
  Effect.gen(function* list() {
    const { problems, states } = yield* everyState;
    const all = states.filter((state) => ROBOTS.has(state.kind));
    const log = yield* EvlogLogger;
    log.set({ home: { vacuums: all.length } });
    const { next_cursor, page } = pageOf(all, cursor, limit);
    return {
      next_cursor,
      problems,
      vacuums: page.map((state) => vacuumOf(states, state)),
    };
  })
);

const startAction = (mower: boolean, byArea: boolean) => {
  if (mower) {
    return "lawn_mower.start_mowing";
  }
  return byArea ? "vacuum.clean_area" : "vacuum.start";
};

export const cleanLive = implement(clean, ({ areas, fanSpeed, vacuum }) =>
  Effect.gen(function* start() {
    const log = yield* EvlogLogger;
    log.set({ home: { areas: areas?.length ?? 0, kind: kindOf(vacuum) } });
    const before = yield* robot(vacuum);
    const target = { entities: [vacuum] };
    const mower = kindOf(vacuum) === "lawn_mower";
    const action = startAction(mower, areas !== undefined);
    // The areas in the vacuum's backend's own ids.
    const data =
      areas === undefined
        ? {}
        : { cleaning_area_id: areas.map((area) => split(area).local) };
    const reached = yield* guardSensitive(action, target, undefined, data);
    if (areas !== undefined && !before.canCleanAreas) {
      return yield* new Refused({
        reason: `${vacuum} does not clean by area here; call smart-home::actions::list for its integration's own room or segment action`,
      });
    }
    const setsSpeed = fanSpeed !== undefined && !mower;
    if (setsSpeed) {
      const speedReached = yield* guardSensitive(
        "vacuum.set_fan_speed",
        target,
        undefined,
        { fan_speed: fanSpeed }
      );
      yield* runAction(
        {
          action: "vacuum.set_fan_speed",
          data: { fan_speed: fanSpeed },
          target,
        },
        speedReached
      );
    }
    if (setsSpeed) {
      const ran = "the fan speed is set";
      const again = yield* judgedAgain(ran, action, target, data);
      yield* runAction({ action, data, target }, again).pipe(
        Effect.mapError(afterStep(ran))
      );
    } else {
      yield* runAction({ action, data, target }, reached);
    }
    return { vacuum: yield* afterActing(robot(vacuum)) };
  })
);

type Command = (typeof commandVacuum.input.Type)["command"];

const VACUUM_COMMANDS: Record<Command, string> = {
  dock: "return_to_base",
  locate: "locate",
  pause: "pause",
  stop: "stop",
};
const MOWER_COMMANDS: Partial<Record<Command, string>> = {
  dock: "dock",
  pause: "pause",
};

export const commandVacuumLive = implement(
  commandVacuum,
  ({ command, vacuum }) =>
    Effect.gen(function* send() {
      const log = yield* EvlogLogger;
      log.set({ home: { command, kind: kindOf(vacuum) } });
      yield* robot(vacuum);
      const mower = kindOf(vacuum) === "lawn_mower";
      const service = mower
        ? MOWER_COMMANDS[command]
        : VACUUM_COMMANDS[command];
      if (service === undefined) {
        return yield* new Refused({ reason: `a mower cannot ${command}` });
      }
      const action = `${mower ? "lawn_mower" : "vacuum"}.${service}`;
      const target = { entities: [vacuum] };
      const reached = yield* guardSensitive(action, target);
      yield* runAction({ action, target }, reached);
      return { vacuum: yield* afterActing(robot(vacuum)) };
    })
);

type Keys = Settings["appliances"];

/** What an entity is called by its integration (its key), else its id's own part. */
const keyOf = (state: State) =>
  state.key ?? split(state.entity).local.slice(state.kind.length + 1);

const minutes = (state: State): number | null => {
  const value = leadingNumber(state.state);
  if (!Number.isFinite(value)) {
    return null;
  }
  switch (state.unit ?? "") {
    case "h": {
      return value * 60;
    }
    case "s": {
      return value / 60;
    }
    case "d": {
      return value * 1440;
    }
    default: {
      return value;
    }
  }
};

const meaningful = (state: State | undefined) =>
  state === undefined || ["unknown", "unavailable", ""].includes(state.state)
    ? null
    : state.state;

/** Minutes a programme has left: its duration sensor, else from when it finishes. */
const minutesLeft = (
  remaining: State | undefined,
  finishTime: number,
  now: number
) => {
  if (remaining !== undefined) {
    return minutes(remaining);
  }
  return Number.isFinite(finishTime)
    ? Math.max(0, (finishTime - now) / 60_000)
    : null;
};

const finishesAtOf = (finishTime: number, left: number | null, now: number) => {
  if (Number.isFinite(finishTime)) {
    return new Date(finishTime).toISOString();
  }
  if (left !== null && left > 0) {
    return new Date(now + left * 60_000).toISOString();
  }
  return null;
};

const deviceOf = (
  devices: ReadonlyMap<string, Device>,
  anchor: State | undefined
) => {
  const id = anchor?.device ?? null;
  return id === null ? undefined : devices.get(id);
};

/** The sensors of a group that say what programme runs, how far along and until when. */
const sensorsOf = (keys: Keys, group: readonly State[]) => {
  const pick = (
    patterns: readonly string[],
    test: (state: State) => boolean = () => true
  ) =>
    group.find(
      (state) =>
        state.kind === "sensor" &&
        test(state) &&
        (matchesAny(patterns, keyOf(state)) ||
          matchesAny(patterns, state.entity))
    );
  const remaining = pick(
    keys.remaining,
    (state) => state.deviceClass !== "timestamp"
  );
  const finish = pick(
    keys.finish,
    (state) => state.deviceClass === "timestamp"
  );
  if (remaining === undefined && finish === undefined) {
    return null;
  }
  const used = new Set([remaining?.entity, finish?.entity]);
  const free = (state: State) => !used.has(state.entity);
  const nonNumeric = (state: State) =>
    free(state) && !Number.isFinite(Number(state.state));
  const program = pick(keys.program, nonNumeric);
  const phase = pick(
    keys.phase,
    (state) => nonNumeric(state) && state !== program
  );
  const status = pick(
    keys.status,
    (state) => nonNumeric(state) && state !== program && state !== phase
  );
  return { finish, phase, program, remaining, status };
};

export const applianceOf = (
  devices: ReadonlyMap<string, Device>,
  keys: Keys,
  group: readonly State[],
  now: number
) => {
  const sensors = sensorsOf(keys, group);
  if (sensors === null) {
    return null;
  }
  const { finish, phase, program, remaining, status } = sensors;
  const finishText = meaningful(finish);
  const finishTime = finishText === null ? Number.NaN : Date.parse(finishText);
  const left = minutesLeft(remaining, finishTime, now);
  const anchor = remaining ?? finish ?? group[0];
  const device = deviceOf(devices, anchor);
  return {
    area: anchor?.area ?? null,
    device: anchor?.device ?? null,
    entities: [remaining, finish, program, phase, status].flatMap((state) =>
      state === undefined ? [] : [state.entity]
    ),
    finishesAt: finishesAtOf(finishTime, left, now),
    manufacturer: device?.manufacturer ?? null,
    name: device?.name ?? anchor?.name ?? "appliance",
    phase: meaningful(phase),
    program: meaningful(program),
    remainingMinutes: left === null ? null : Math.round(left * 10) / 10,
    status: meaningful(status),
  };
};

export const appliancesLive = implement(appliances, ({ cursor, limit }) =>
  Effect.gen(function* list() {
    const [statePage, devicePage, current] = yield* Effect.all(
      [everyState, everyDevice, settings.get],
      { concurrency: "unbounded" }
    );
    const { problems, states } = statePage;
    const { devices: all, problems: deviceProblems } = devicePage;
    const devices = new Map(all.map((device) => [device.id, device]));
    const groups = new Map<string, State[]>();
    for (const state of states) {
      const key = state.device ?? state.entity;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, [state]);
      } else {
        group.push(state);
      }
    }
    const now = Date.now();
    const found = [...groups.values()].flatMap((group) => {
      const appliance = applianceOf(devices, current.appliances, group, now);
      return appliance === null ? [] : [appliance];
    });
    const log = yield* EvlogLogger;
    log.set({ home: { appliances: found.length } });
    const { next_cursor, page } = pageOf(found, cursor, limit);
    return {
      appliances: page,
      next_cursor,
      problems: [
        ...problems,
        ...deviceProblems.filter(
          (issue) =>
            !problems.some(
              (other) =>
                other.backend === issue.backend && other.reason === issue.reason
            )
        ),
      ],
    };
  })
);
