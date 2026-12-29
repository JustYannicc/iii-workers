// Reading the home: what the backend is connected to, areas, devices, states, actions, history
// and pictures.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { fromLayer } from "smart-home/backend";
import { NotFound, Refused } from "smart-home/errors";
import { CONTRACT } from "smart-home/provider";

import {
  actions,
  areas,
  devices,
  history,
  image,
  info,
  states,
} from "../contracts.ts";
import { HomeAssistant } from "../ha/backend.ts";
import type { PictureKind } from "../ha/backend.ts";
import { decode, RawHistorySchema, RawServicesSchema } from "../ha/raw.ts";
import { entityId, entityIds } from "../ids.ts";
import {
  areasOf,
  devicesOf,
  domainOf,
  floorsOf,
  listOf,
  safeAttributes,
  stateOf,
} from "../model.ts";
import { addressFor, putPicture } from "../upload.ts";
import { page, rawStates, read, registry } from "./home.ts";

export const infoLive = implement(info, () =>
  Effect.gen(function* readInfo() {
    yield* fromLayer();
    const ha = yield* HomeAssistant;
    // Waits for a connection as any call would, so a worker that just started says how it went;
    // a backend that cannot connect says why instead of failing.
    const entities = yield* ha.registry.pipe(
      Effect.map((reg) => reg.entities.size),
      Effect.orElseSucceed(() => 0)
    );
    const now = yield* ha.status;
    const log = yield* EvlogLogger;
    log.set({
      home: { connected: now.connected, entities, version: now.version },
    });
    return { contract: CONTRACT, entities, ...now };
  })
);

export const areasLive = implement(areas, (paging) =>
  Effect.gen(function* listAreas() {
    yield* fromLayer();
    const reg = yield* registry;
    const { items, next, start } = yield* page(areasOf(reg), paging);
    const log = yield* EvlogLogger;
    log.set({ home: { areas: items.length, cursor: paging.cursor } });
    // Every floor, on the first page only.
    return {
      areas: items,
      floors: start === 0 ? floorsOf(reg) : [],
      next_cursor: next,
    };
  })
);

export const devicesLive = implement(devices, (paging) =>
  Effect.gen(function* listDevices() {
    yield* fromLayer();
    const reg = yield* registry;
    const { items, next } = yield* page(devicesOf(reg), paging);
    const log = yield* EvlogLogger;
    log.set({ home: { cursor: paging.cursor, devices: items.length } });
    return { devices: items, next_cursor: next };
  })
);

export const statesLive = implement(states, ({ entities, ...paging }) =>
  Effect.gen(function* listStates() {
    yield* fromLayer();
    if (entities !== undefined) {
      yield* entityIds(entities);
    }
    const [reg, raw] = yield* Effect.all([registry, rawStates], {
      concurrency: "unbounded",
    });
    const only = entities === undefined ? undefined : new Set(entities);
    const found = raw
      .filter((state) => only === undefined || only.has(state.entity_id))
      .map((state) => stateOf(reg, state));
    const { items, next } = yield* page(found, paging);
    const log = yield* EvlogLogger;
    log.set({
      home: {
        asked: entities?.length,
        cursor: paging.cursor,
        states: items.length,
      },
    });
    return { next_cursor: next, states: items };
  })
);

const decodeServices = decode(RawServicesSchema, "the actions");

const isJson = Schema.is(Schema.Json);
const isJsonObjectLike = (value: Schema.Json | undefined) =>
  Schema.is(Schema.JsonObject)(value) ||
  Schema.is(Schema.Array(Schema.Json))(value);

const entriesOf = (value: Schema.Json | undefined): [string, Schema.Json][] => {
  if (Schema.is(Schema.JsonObject)(value)) {
    return Object.entries(value);
  }
  if (Schema.is(Schema.Array(Schema.Json))(value)) {
    return value.map((item, index) => [String(index), item]);
  }
  return [];
};

interface Field {
  description: string | null;
  example: Schema.Json;
  name: string;
  required: boolean;
}

interface HistoryRequest {
  entity_ids: string[];
  minimal_response: boolean;
  no_attributes: boolean;
  significant_changes_only: boolean;
  start_time: string;
  type: "history/history_during_period";
  end_time?: string;
}

interface HistoryChange {
  at: string;
  state: string;
  attributes?: Record<string, Schema.Json>;
}

const fieldsOf = (raw: Schema.Json | undefined): Field[] =>
  entriesOf(raw).flatMap(([name, field]): Field[] => {
    if (!isJsonObjectLike(field)) {
      return [];
    }
    const details: Schema.JsonObject = Schema.is(Schema.JsonObject)(field)
      ? field
      : {};
    // A section groups fields of its own.
    if (
      Schema.is(Schema.JsonObject)(field) &&
      "fields" in field &&
      (field.fields === null || isJsonObjectLike(field.fields))
    ) {
      return fieldsOf(field.fields);
    }
    return [
      {
        description: Schema.is(Schema.String)(details.description)
          ? details.description
          : null,
        example: isJson(details.example) ? details.example : null,
        name,
        required: details.required === true,
      },
    ];
  });

/** The entity domains an action's target takes. */
const targetKinds = (target: Schema.Json | undefined): string[] => {
  if (!Schema.is(Schema.JsonObject)(target)) {
    return [];
  }
  return listOf(target.entity).flatMap((filter) => {
    if (!Schema.is(Schema.JsonObject)(filter)) {
      return [];
    }
    return listOf(filter.domain).filter((kind) =>
      Schema.is(Schema.String)(kind)
    );
  });
};

export const actionsLive = implement(actions, ({ kind, ...paging }) =>
  Effect.gen(function* listActions() {
    yield* fromLayer();
    const raw = yield* read({ type: "get_services" }).pipe(
      Effect.flatMap(decodeServices)
    );
    const found = Object.entries(raw)
      .filter(([domain]) => kind === undefined || domain === kind)
      .flatMap(([domain, services]) =>
        Object.entries(services).map(([name, service]) => ({
          action: `${domain}.${name}`,
          fields: fieldsOf(service.fields),
          kinds: [...new Set(targetKinds(service.target))].toSorted(),
          returnsResponse: service.response !== undefined,
        }))
      )
      .toSorted((a, b) => a.action.localeCompare(b.action));
    const { items, next } = yield* page(found, paging);
    const log = yield* EvlogLogger;
    log.set({ home: { actions: items.length, cursor: paging.cursor, kind } });
    return { actions: items, next_cursor: next };
  })
);

const decodeHistory = decode(RawHistorySchema, "the history");

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

export const historyLive = implement(
  history,
  ({ attributes, entities, from, to, ...paging }) =>
    Effect.gen(function* readHistory() {
      yield* fromLayer();
      const { items, next } = yield* page(yield* entityIds(entities), paging);
      const request: HistoryRequest = {
        entity_ids: items,
        minimal_response: true,
        no_attributes: attributes !== true,
        significant_changes_only: false,
        start_time: from,
        type: "history/history_during_period",
      };
      if (to !== undefined) {
        request.end_time = to;
      }
      const raw = yield* read(
        Schema.decodeUnknownSync(Schema.JsonObject)(request)
      ).pipe(Effect.flatMap(decodeHistory));
      const log = yield* EvlogLogger;
      log.set({ home: { entities: items.length, from, to } });
      return {
        entities: items.map((entity) => {
          const changes = (raw[entity] ?? []).map((point) => {
            const change: HistoryChange = {
              at: iso(point.lc ?? point.lu),
              state: point.s,
            };
            if (point.a !== undefined) {
              change.attributes = safeAttributes(point.a);
            }
            return change;
          });
          return { changes, entity };
        }),
        next_cursor: next,
      };
    })
);

const isPictureKind = (kind: string): kind is PictureKind =>
  kind === "camera" || kind === "image";

export const imageLive = implement(image, ({ entity, upload }) =>
  Effect.gen(function* readImage() {
    // It puts a camera's picture at the address its caller gives: the layer's alone.
    yield* fromLayer();
    const checked = yield* entityId(entity);
    const kind = domainOf(checked);
    if (!isPictureKind(kind)) {
      return yield* new NotFound({ id: entity, kind: "entity" });
    }
    const ha = yield* HomeAssistant;
    const { bytes, mimeType } = yield* ha.picture(kind, checked);
    // Into storage at the address the layer gave: the picture never crosses the engine.
    const address = addressFor(upload, mimeType);
    if (address === null) {
      return yield* new Refused({
        reason: "the picture is of a type storage does not take here",
      });
    }
    const size = yield* putPicture(address.url, bytes, address.contentType);
    const log = yield* EvlogLogger;
    log.set({ home: { bytes: size, kind, mimeType } });
    return { mimeType, size };
  })
);
