// Reading the home, across its backends.
import { Clock, Effect, Exit } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { NotFound, Refused } from "../contracts/errors.ts";
import { CONTRACT } from "../contracts/provider.ts";
import {
  getDevice,
  getState,
  history,
  image,
  imageLink,
  listActions,
  listAreas,
  listBackends,
  listDevices,
  listStates,
} from "../contracts/read.ts";
import type { ActionInfo } from "../contracts/read.ts";
import type { Floor } from "../contracts/shapes.ts";
import { HomeMachine } from "../machine.ts";
import { holdsWords, kindOfId, lowerText, setWhenPresent } from "../model.ts";
import {
  allPages,
  ask,
  backendOf,
  backends,
  fanOut,
  join,
  missingBackends,
  pageOf,
  usable,
} from "../router.ts";
import type { InputOf } from "../router.ts";
import { askedFor } from "../sensitive.ts";
import { settings } from "../settings.ts";
import {
  discardPicture,
  inspectPicture,
  pictureObject,
  recordedPicture,
  readFrom,
  recordPicture,
  uploadTo,
} from "../storage.ts";
import { refuseWithheld, withheldNow } from "../withheld.ts";
import {
  devicesOf,
  everyDevice,
  everyState,
  stateById,
  statesOf,
} from "./home.ts";

export const listBackendsLive = implement(listBackends, () =>
  Effect.gen(function* list() {
    const all = yield* backends;
    const log = yield* EvlogLogger;
    log.set({
      home: { backends: all.map((each) => `${each.backend}:${each.usable}`) },
    });
    return {
      backends: all,
      contract: CONTRACT,
      problems: yield* missingBackends(all),
    };
  })
);

export const listAreasLive = implement(listAreas, ({ cursor, limit }) =>
  Effect.gen(function* areas() {
    const { problems, results } = yield* fanOut((backend) =>
      Effect.gen(function* everyArea() {
        const floors: Floor[] = [];
        const found = yield* allPages(backend, (from) =>
          ask(backend, (home) =>
            call(home.areas, from === undefined ? {} : { cursor: from })
          ).pipe(
            Effect.map((page) => {
              floors.push(...page.floors);
              return { items: page.areas, next: page.next_cursor };
            })
          )
        );
        return { areas: found, floors };
      })
    );
    const log = yield* EvlogLogger;
    log.set({ home: { backends: results.length, problems: problems.length } });
    const { next_cursor, page } = pageOf(
      results.flatMap(({ backend, value }) =>
        value.areas.map((area) => ({
          ...area,
          floor: area.floor === null ? null : join(backend, area.floor),
          id: join(backend, area.id),
        }))
      ),
      cursor,
      limit
    );
    return {
      areas: page,
      floors: results.flatMap(({ backend, value }) =>
        value.floors.map((floor) => ({ ...floor, id: join(backend, floor.id) }))
      ),
      next_cursor,
      problems,
    };
  })
);

export const listDevicesLive = implement(
  listDevices,
  ({ area, cursor, limit, query }) =>
    Effect.gen(function* devices() {
      const { devices: all, problems } = yield* everyDevice.pipe(
        Effect.orElseSucceed(() => ({ devices: [], problems: [] }))
      );
      const found = all.filter(
        (device) =>
          (area === undefined || device.area === area) &&
          (query === undefined ||
            holdsWords(
              lowerText(device.name, device.manufacturer, device.model),
              query
            ))
      );
      const { next_cursor, page } = pageOf(found, cursor, limit);
      const log = yield* EvlogLogger;
      log.set({ home: { byArea: area !== undefined, devices: found.length } });
      return { devices: page, next_cursor, problems };
    })
);

export const getDeviceLive = implement(getDevice, ({ device: id }) =>
  Effect.gen(function* device() {
    const { backend } = yield* backendOf(id, "device");
    const devices = yield* devicesOf(backend);
    const found = devices.find((candidate) => candidate.id === id);
    if (found === undefined) {
      return yield* new NotFound({ id, kind: "device" });
    }
    // Only the device's own entities, by the backend's ids.
    const states = yield* statesOf(
      backend,
      found.entities.map((entity) => entity.slice(backend.length + 1))
    );
    const log = yield* EvlogLogger;
    log.set({ home: { states: found.entities.length } });
    return {
      device: found,
      states: states.filter((state) => state.device === id),
    };
  })
);

export const listStatesLive = implement(
  listStates,
  ({ area, cursor, device, entities, kind, limit, query }) =>
    Effect.gen(function* states() {
      const { problems, states: all } = yield* everyState.pipe(
        Effect.orElseSucceed(() => ({ problems: [], states: [] }))
      );
      const found = all.filter(
        (state) =>
          (area === undefined || state.area === area) &&
          (device === undefined || state.device === device) &&
          (kind === undefined || state.kind === kind) &&
          (entities === undefined || entities.includes(state.entity)) &&
          (query === undefined ||
            holdsWords(lowerText(state.name, state.entity), query))
      );
      const { next_cursor, page } = pageOf(found, cursor, limit);
      const log = yield* EvlogLogger;
      log.set({
        home: {
          byArea: area !== undefined,
          byDevice: device !== undefined,
          kind,
          states: found.length,
        },
      });
      return { next_cursor, problems, states: page };
    })
);

export const getStateLive = implement(getState, ({ entity }) =>
  Effect.gen(function* state() {
    const log = yield* EvlogLogger;
    log.set({ home: { kind: kindOfId(entity) } });
    return yield* stateById(entity);
  })
);

export const listActionsLive = implement(
  listActions,
  ({ cursor, kind, limit }) =>
    Effect.gen(function* actions() {
      const { sensitive } = yield* settings.get;
      const { problems, results } = yield* fanOut((backend) =>
        allPages(backend, (next) =>
          ask(backend, (home) =>
            call(home.actions, actionsInput(kind, next))
          ).pipe(
            Effect.map((page) => ({
              items: page.actions,
              next: page.next_cursor,
            }))
          )
        ).pipe(Effect.map((all) => ({ actions: all })))
      );
      const found: ActionInfo[] = results
        .flatMap(({ backend, value }) =>
          value.actions.map((action) => ({
            ...action,
            backend,
            sensitive: askedFor(sensitive, action.action),
          }))
        )
        .toSorted(
          (a, b) =>
            a.action.localeCompare(b.action) ||
            a.backend.localeCompare(b.backend)
        );
      const { next_cursor, page } = pageOf(found, cursor, limit);
      const log = yield* EvlogLogger;
      log.set({ home: { actions: found.length, kind } });
      return { actions: page, next_cursor, problems };
    })
);

const actionsInput = (kind: string | undefined, cursor: string | undefined) => {
  const input: InputOf<"actions"> = {};
  setWhenPresent(input, "kind", kind);
  setWhenPresent(input, "cursor", cursor);
  return input;
};

const historyInput = (
  entities: readonly string[],
  from: string,
  options: {
    readonly attributes: boolean | undefined;
    readonly cursor: string | undefined;
    readonly limit: number | undefined;
    readonly to: string | undefined;
  }
) => {
  const input: InputOf<"history"> = { entities, from };
  setWhenPresent(input, "attributes", options.attributes);
  setWhenPresent(input, "cursor", options.cursor);
  setWhenPresent(input, "limit", options.limit);
  setWhenPresent(input, "to", options.to);
  return input;
};

/** A history cursor: the backend whose entities the page holds, and that backend's cursor. */
const historyCursor = (cursor: string | undefined) => {
  if (cursor === undefined) {
    return { at: 0, inner: undefined };
  }
  const [at, ...rest] = cursor.split("|");
  const inner = rest.join("|");
  return {
    at: Math.trunc(Number(at ?? "0")) || 0,
    inner: inner === "" ? undefined : inner,
  };
};

/** Where the next history page starts: this backend's next page, else the next backend. */
const nextHistoryCursor = (at: number, inner: string | null, count: number) => {
  if (inner !== null) {
    return `${at}|${inner}`;
  }
  return at + 1 < count ? `${at + 1}|` : null;
};

export const historyLive = implement(
  history,
  ({ attributes, cursor, entities, from, limit, to }) =>
    Effect.gen(function* readHistory() {
      yield* refuseWithheld(entities);
      const { historyHours } = yield* settings.get;
      const start =
        from ?? new Date(Date.now() - historyHours * 3_600_000).toISOString();
      const byBackend = new Map<string, string[]>();
      const known = yield* usable;
      for (const id of entities) {
        const { backend, local } = yield* backendOf(id, "entity", known);
        byBackend.set(backend, [...(byBackend.get(backend) ?? []), local]);
      }
      const order = [...byBackend.keys()].toSorted();
      const { at, inner } = historyCursor(cursor);
      const backend = order[at];
      const log = yield* EvlogLogger;
      log.set({ home: { entities: entities.length, from: start, to } });
      if (backend === undefined) {
        return { entities: [], next_cursor: null };
      }
      const page = yield* ask(backend, (home) =>
        call(
          home.history,
          historyInput(byBackend.get(backend) ?? [], start, {
            attributes,
            cursor: inner,
            limit,
            to,
          })
        )
      );
      const next = nextHistoryCursor(at, page.next_cursor, order.length);
      return {
        entities: page.entities.map((each) => ({
          ...each,
          entity: join(backend, each.entity),
        })),
        next_cursor: next,
      };
    })
);

export const imageLive = implement(image, ({ entity }) =>
  Effect.gen(function* readImage() {
    // A withheld entity's picture (a person's photo) is not handed out either.
    yield* refuseWithheld([entity]);
    const { backend, local } = yield* backendOf(entity, "entity");
    const { pictures } = yield* settings.get;
    const { picturesBucket } = yield* HomeMachine;
    // The backend puts the picture into storage; only addresses cross the engine.
    const object = pictureObject(picturesBucket);
    const upload = yield* uploadTo(object);
    const putAt = yield* Clock.currentTimeMillis;
    const stored = yield* Effect.gen(function* checkPicture() {
      yield* recordPicture({ ...object, entity, putAt });
      const picture = yield* ask(backend, (home) =>
        call(home.image, { entity: local, upload })
      );
      const checked = yield* inspectPicture(object);
      if (
        !checked.content_type.startsWith("image/") ||
        checked.size < 1 ||
        checked.size > pictures.maxBytes ||
        checked.size !== picture.size
      ) {
        return yield* new Refused({
          reason: "the stored picture failed its content type or size checks",
        });
      }
      return checked;
    }).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) ? Effect.void : discardPicture(object)
      )
    );
    const log = yield* EvlogLogger;
    log.set({
      home: {
        kind: kindOfId(entity),
        mimeType: stored.content_type,
        size: stored.size,
      },
    });
    return {
      bucket: object.bucket,
      entity,
      key: object.key,
      mimeType: stored.content_type,
      size: stored.size,
    };
  })
);

export const imageLinkLive = implement(imageLink, ({ key }) =>
  Effect.gen(function* pictureLink() {
    const { pictures } = yield* settings.get;
    const record = yield* recordedPicture(key, pictures.minutes);
    // A picture taken before its kind was withheld opens no more, answered as one never taken.
    const withheld = yield* withheldNow;
    if (record.entity !== undefined && withheld(record.entity)) {
      return yield* new Refused({
        reason: "the key does not name a recorded picture",
      });
    }
    const signed = yield* readFrom({
      bucket: record.bucket,
      key,
      minutes: pictures.minutes,
    });
    return { expires: signed.expires_at, url: signed.url };
  })
);
