// What every handler asks of Home Assistant: the registry, the current states, one action, what a
// target reaches; the failures its errors become; and the paging every list shares.
import { Effect, Schema } from "effect";
import {
  BackendFailed,
  MAY_HAVE_HAPPENED,
  NotFound,
  Refused,
} from "home/errors";
import type { Target } from "home/shapes";

import { BACKEND } from "../contracts.ts";
import { HomeAssistant } from "../ha/backend.ts";
import type { HaError } from "../ha/connection.ts";
import { decode, RawStateSchema } from "../ha/raw.ts";
import type { Message } from "../ha/wire.ts";
import { checkTarget } from "../ids.ts";
import { domainOf, haTarget } from "../model.ts";

const decodeStates = decode(Schema.Array(RawStateSchema), "the states");

export const registry = HomeAssistant.use((ha) => ha.registry);

const snakeCase = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "") || "unknown_error";

/**
 * Home Assistant's error as the layer's failure. `not_found` is NotFound where the caller says
 * what was not found; data Home Assistant would not take (`invalid_format`) is Refused; anything
 * else (`unauthorized`, `service_validation_error`, `home_assistant_error`, …) is BackendFailed
 * under the integration's own key when it gave one, else Home Assistant's code.
 */
export const failureOf =
  (notFound?: () => NotFound) =>
  (
    error: HaError
  ): Effect.Effect<never, NotFound | Refused | BackendFailed> => {
    if (error.code === "not_found" && notFound !== undefined) {
      return Effect.fail(notFound());
    }
    if (error.code === "invalid_format") {
      return Effect.fail(new Refused({ reason: error.reason }));
    }
    return Effect.fail(
      new BackendFailed({
        backend: BACKEND,
        code: snakeCase(error.translationKey ?? error.code),
        reason: error.reason,
      })
    );
  };

// Domains whose actions run other actions.
const STARTS_OTHERS = new Set(["homeassistant", "script"]);

/**
 * An action Home Assistant took on and then failed: it answers for one entity of several, and the
 * others may have acted. One it does not have ran nowhere, nor did one whose data it would not take,
 * unless that action starts others: homeassistant.turn_on one for each kind, a script its steps.
 */
const partlyRun =
  (action: string) => (failure: NotFound | Refused | BackendFailed) => {
    if (failure instanceof BackendFailed) {
      return new BackendFailed({
        backend: failure.backend,
        code: failure.code,
        reason: `${failure.reason}; ${MAY_HAVE_HAPPENED}`,
      });
    }
    return failure instanceof Refused && STARTS_OTHERS.has(domainOf(action))
      ? new Refused({ reason: `${failure.reason}; ${MAY_HAVE_HAPPENED}` })
      : failure;
  };

/** A request, Home Assistant's error as the layer's failure. */
export const read = (message: Message, notFound?: () => NotFound) =>
  HomeAssistant.use((ha) =>
    ha.request(message).pipe(Effect.catchTag("HaError", failureOf(notFound)))
  );

/** Every raw state, as Home Assistant holds it now. */
export const rawStates = read({ type: "get_states" }).pipe(
  Effect.flatMap(decodeStates)
);

interface CallServiceRequest {
  domain: string;
  return_response: boolean;
  service: string;
  service_data: Schema.JsonObject;
  target?: Schema.JsonObject;
  type: "call_service";
}

/** Runs an action, answering its response when asked; NotFound for an action that is not there. */
// An action as Home Assistant names its services: domain.service, nothing else.
const ACTION = /^(?<domain>[a-z0-9_]+)\.(?<service>[a-z0-9_]+)$/u;

export const runAction = (input: {
  readonly action: string;
  readonly data?: Schema.JsonObject | undefined;
  readonly target?: Target | undefined;
  readonly response?: boolean | undefined;
}) =>
  Effect.gen(function* run() {
    const parts = ACTION.exec(input.action)?.groups;
    if (parts?.domain === undefined || parts.service === undefined) {
      return yield* new NotFound({ id: input.action, kind: "action" });
    }
    const target = haTarget(yield* checkTarget(input.target));
    // Only call_service: the action's two parts are fields of it, never the command.
    const request: CallServiceRequest = {
      domain: parts.domain,
      return_response: input.response === true,
      service: parts.service,
      service_data: input.data ?? {},
      type: "call_service",
    };
    if (target !== undefined) {
      request.target = target;
    }
    const answer = yield* HomeAssistant.use((ha) =>
      ha
        .act(Schema.decodeUnknownSync(Schema.JsonObject)(request))
        .pipe(
          Effect.catchTag("HaError", (error) =>
            failureOf(() => new NotFound({ id: input.action, kind: "action" }))(
              error
            ).pipe(Effect.mapError(partlyRun(input.action)))
          )
        )
    );
    const response = Schema.is(Schema.JsonObject)(answer)
      ? answer.response
      : null;
    return response ?? null;
  });

/**
 * The entities a target references, as Home Assistant itself expands it for an action: areas,
 * devices and their child devices, floors, labels, and old-style groups' members.
 */
export const referencedBy = (target: Target | undefined) =>
  Effect.gen(function* referenced() {
    const asked = haTarget(yield* checkTarget(target));
    if (asked === undefined || Object.keys(asked).length === 0) {
      return [];
    }
    const answer = yield* read(
      Schema.decodeUnknownSync(Schema.JsonObject)({
        expand_group: true,
        target: asked,
        type: "extract_from_target",
      })
    );
    const entities = Schema.is(Schema.JsonObject)(answer)
      ? answer.referenced_entities
      : undefined;
    return Schema.is(Schema.Array(Schema.Json))(entities)
      ? entities.filter((entity) => Schema.is(Schema.String)(entity))
      : [];
  });

const DEFAULT_LIMIT = 100;
const OFFSET = /^(?:0|[1-9]\d*)$/u;

export interface Paging {
  readonly cursor?: string;
  readonly limit?: number;
}

/** Where a page starts and ends in the whole list; Refused for a cursor no list gave. */
export const bounds = ({
  cursor,
  limit,
}: Paging): Effect.Effect<{ start: number; end: number }, Refused> => {
  if (cursor !== undefined && !OFFSET.test(cursor)) {
    return Effect.fail(
      new Refused({
        reason:
          "the cursor is not one this list gave: pass next_cursor back as it is",
      })
    );
  }
  const start = cursor === undefined ? 0 : Number(cursor);
  return Effect.succeed({ end: start + (limit ?? DEFAULT_LIMIT), start });
};

/** One page of a list: the cursor is the offset of the page's first item, as text. */
export const page = <A>(
  all: readonly A[],
  paging: Paging
): Effect.Effect<{ items: A[]; next: string | null; start: number }, Refused> =>
  bounds(paging).pipe(
    Effect.map(({ end, start }) => ({
      items: all.slice(start, end),
      next: end < all.length ? String(end) : null,
      start,
    }))
  );
