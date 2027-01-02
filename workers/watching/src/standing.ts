// Where a thing stands: out or not, who has it, and where it was asked for.
import { Clock, Effect } from "effect";
import type { Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";
import { call, EvlogLogger, implement } from "iii-effect";

import { keysOf } from "./by-thing.ts";
import {
  getAvailability,
  listRequests,
  recordRequest,
  withdrawRequest,
} from "./contracts.ts";
import type { Release } from "./contracts.ts";
import { fanOut, stamped } from "./fan-out.ts";
import {
  asRequest,
  keepRequest,
  readRequests,
  requestsFor,
  withdraw,
} from "./requests-store.ts";
import type { Item, Problem } from "./shapes.ts";
import { unavailable } from "./store.ts";

/** Reads and changes the requests in one transaction, so two calls at once make one line. */
const changing = <A, R>(
  change: Effect.Effect<A, Schema.SchemaError | SqlError.SqlError, R>
) =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.withTransaction(change)),
    Effect.mapError(unavailable)
  );

/**
 * Whether it is out. The day its own service gives comes first, then the day a service that has it
 * gives. Without one, `published_at` in the past says that the thing was there by then, which is
 * out for everything but a stream: that one is announced before it begins.
 */
const releaseOf = (
  item: Item,
  here: readonly Item[],
  nowMs: number
): Release => {
  const isToCome = (at: string) => Date.parse(at) > nowMs;
  const at = [item, ...here]
    .map(({ released_at: released }) => released)
    .find((each) => each !== undefined);
  if (at !== undefined) {
    return { at, state: isToCome(at) ? "scheduled" : "released" };
  }
  const { kind, live, published_at: published } = item;
  if (published !== undefined && isToCome(published)) {
    return { at: published, state: "scheduled" };
  }
  const isOut =
    here.length > 0 ||
    live === true ||
    (published !== undefined && kind !== "stream");
  return { state: isOut ? "released" : "unknown" };
};

type NotFound = (typeof getAvailability.output.Type)["not_found"][number];

/** Whether two items are one thing: they have an exact id in common. */
const isSameAs = (item: Item) => {
  const keys = new Set(keysOf(item));
  return (other: Item) => keysOf(other).some((key) => keys.has(key));
};

const notCertain = (service: string, account: string): Problem => ({
  account,
  code: "not_certain",
  message: `${service} found something it takes for this, but no id says that it is exactly this thing.`,
  service,
});

const availabilityLive = implement(getAvailability, ({ item, ...narrowed }) =>
  Effect.gen(function* availabilityHandler() {
    const log = yield* EvlogLogger;
    const { problems, results } = yield* fanOut(
      "items::find",
      narrowed,
      ({ find }, { account }) =>
        call(find, account === undefined ? { item } : { account, item }).pipe(
          Effect.map((found) => ({ ...found, next_cursor: null }))
        )
    );
    const isIt = isSameAs(item);
    const here: Item[] = [];
    const notFound: NotFound[] = [];
    const said = [...problems];
    for (const { source, value } of results) {
      const { service } = source;
      const { account, items, looked_in, looked_up, more } = value;
      // A backend's word is not enough: what it found has to share an exact id.
      const same = stamped(account, items).filter(isIt);
      here.push(...same);
      if (items.length === 0) {
        notFound.push({
          account,
          looked_in,
          looked_up,
          ...(more && { more }),
          service,
        });
      } else if (same.length === 0) {
        said.push(notCertain(service, account));
      }
    }
    const asked = yield* requestsFor(item, here).pipe(
      Effect.mapError(unavailable)
    );
    const release = releaseOf(item, here, yield* Clock.currentTimeMillis);
    const requests = asked.map(asRequest);
    log.set({
      watching: {
        here: here.map(({ service }) => service),
        item: item.id,
        release: release.state,
        requests: requests.length,
        service: item.service,
      },
    });
    return { here, not_found: notFound, problems: said, release, requests };
  })
);

const recordLive = implement(recordRequest, (asking) =>
  Effect.gen(function* recordRequestHandler() {
    const log = yield* EvlogLogger;
    const { change, row } = yield* changing(keepRequest(asking));
    log.set({
      watching: {
        change,
        item: asking.item.id,
        request: row.id,
        service: asking.item.service,
      },
    });
    return { change, request: asRequest(row) };
  })
);

const withdrawLive = implement(withdrawRequest, ({ id }) =>
  Effect.gen(function* withdrawHandler() {
    const log = yield* EvlogLogger;
    const wasOpen = yield* changing(withdraw(id));
    log.set({ watching: { request: id, was_open: wasOpen } });
    return { was_open: wasOpen };
  })
);

const listLive = implement(
  listRequests,
  ({ limit = 50, offset = 0, state = "open" }) =>
    Effect.gen(function* listRequestsHandler() {
      const log = yield* EvlogLogger;
      const rows = yield* readRequests(state === "withdrawn").pipe(
        Effect.mapError(unavailable)
      );
      log.set({ watching: { state, total: rows.length } });
      return {
        requests: rows.slice(offset, offset + limit).map(asRequest),
        total: rows.length,
      };
    })
);

export const standingLive = [
  availabilityLive,
  recordLive,
  withdrawLive,
  listLive,
] as const;
