import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { HistoryReadFailure } from "../history-contract.ts";
import type { Cursor, HistoryEvent, ImportRun } from "./history-db.ts";
import type { HistoryKey } from "./history-ids.ts";
import { ManagerRow, normalizeManagerEvent } from "./manager-event.ts";

export { HOUR_MS } from "./manager-event.ts";

type ManagerPage =
  | { readonly refused: true }
  | {
      readonly refused: false;
      readonly events: readonly HistoryEvent[];
      readonly next: Cursor | null;
    };

const PAGE_SIZE = 5000;
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Page = Schema.Struct({
  events: Schema.Struct({
    items: Schema.Array(ManagerRow).check(Schema.isMaxLength(PAGE_SIZE)),
    has_more: Schema.Boolean,
    next_before_ms: Schema.Int,
    next_before_id: Schema.Int,
  }),
});

export const managerBase = (url: string) =>
  new URL(url).href.replace(/\/+$/u, "").replace(/\/v0\/management$/u, "");

export const historyFailure = (message: string) =>
  new HistoryReadFailure({ message });

export const privateHttp = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })
  );

const isEarlier = (ms: number, id: number, than: Cursor) =>
  ms < than.ms || (ms === than.ms && id < than.id);

interface AnalyticsRequest {
  readonly from_ms: number;
  readonly to_ms: number;
  readonly include:
    | {
        readonly events_page: {
          limit: number;
          before_ms?: number;
          before_id?: number;
        };
      }
    | {
        readonly drilldown_preview: {
          from_ms: number;
          to_ms: number;
          limit: number;
        };
      };
}

const analytics = <A>(
  base: string,
  key: Redacted.Redacted,
  body: AnalyticsRequest,
  timeout: number,
  decode: (
    json: Effect.Effect<unknown, unknown>
  ) => Effect.Effect<A, HistoryReadFailure>
) => {
  const request = HttpClientRequest.post(
    `${base}/v0/management/monitoring/analytics`
  ).pipe(
    HttpClientRequest.bearerToken(Redacted.value(key)),
    HttpClientRequest.bodyJsonUnsafe({
      ...body,
      filters: { include_failed: true },
    })
  );
  return privateHttp(
    HttpClient.execute(request).pipe(
      Effect.flatMap(
        (response): Effect.Effect<A | null, HistoryReadFailure> => {
          if (response.status === 401 || response.status === 403) {
            return Effect.succeed(null);
          }
          if (response.status < 200 || response.status >= 300) {
            return Effect.fail(
              historyFailure(
                `CPA Manager Plus returned HTTP ${response.status}.`
              )
            );
          }
          return decode(response.json);
        }
      ),
      Effect.catchTag("HttpClientError", () =>
        Effect.fail(
          historyFailure("The gateway could not reach CPA Manager Plus.")
        )
      ),
      Effect.timeoutOrElse({
        duration: `${timeout} seconds`,
        orElse: () =>
          Effect.fail(
            historyFailure("CPA Manager Plus did not answer in time.")
          ),
      })
    )
  );
};

export const readManagerPage = (
  base: string,
  key: Redacted.Redacted,
  run: ImportRun,
  timeout: number,
  idKey: HistoryKey
): Effect.Effect<ManagerPage, HistoryReadFailure, HttpClient.HttpClient> => {
  const { cursor } = run;
  // Shrink the range after each page so Manager Plus does less work computing total_count.
  const to = cursor === null ? run.to : Math.min(run.to, cursor.ms + 1);
  return analytics(
    base,
    key,
    {
      from_ms: run.from,
      to_ms: to,
      include: {
        events_page:
          cursor === null
            ? { limit: PAGE_SIZE }
            : { limit: PAGE_SIZE, before_ms: cursor.ms, before_id: cursor.id },
      },
    },
    timeout,
    (json) => decodeEventPage(json, run, to, idKey)
  ).pipe(Effect.map((page) => page ?? { refused: true }));
};

const DailyCount = Schema.Struct({
  events: Schema.Struct({ total_count: count }),
});

export const readManagerDayCount = (
  base: string,
  key: Redacted.Redacted,
  from: number,
  to: number,
  timeout: number
) =>
  analytics(
    base,
    key,
    {
      from_ms: from,
      to_ms: to,
      include: { events_page: { limit: 1 } },
    },
    timeout,
    (json) =>
      json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(DailyCount)),
        Effect.map(({ events }) => events.total_count),
        Effect.mapError(() =>
          historyFailure("CPA Manager Plus returned an invalid daily count.")
        )
      )
  );

const invalid = () =>
  historyFailure("CPA Manager Plus returned an invalid event page.");

const decodeEventPage = (
  json: Effect.Effect<unknown, unknown>,
  run: ImportRun,
  to: number,
  idKey: HistoryKey
) =>
  Effect.gen(function* decodePage() {
    const body = yield* json.pipe(Effect.mapError(invalid));
    const { events } = yield* Schema.decodeUnknownEffect(Page)(body).pipe(
      Effect.mapError(invalid)
    );
    const { next_before_ms: ms, next_before_id: id, items } = events;
    const next = events.has_more ? { ms, id } : null;
    if (
      items.some(
        (row) => row.timestamp_ms < run.from || row.timestamp_ms >= to
      ) ||
      (next !== null &&
        (id <= 0 ||
          items.at(-1)?.timestamp_ms !== ms ||
          (run.cursor !== null && !isEarlier(ms, id, run.cursor))))
    ) {
      return yield* invalid();
    }
    if (
      items.some(
        (row) =>
          !Number.isSafeInteger(row.timestamp_ms) || row.timestamp_ms >= 8.64e15
      )
    ) {
      return yield* invalid();
    }
    return {
      refused: false,
      events: items.map((row) => normalizeManagerEvent(idKey, row)),
      next,
    } as const;
  });

// Manager Plus counts every events_page filter. A drilldown preview only reads the first row,
// so it can locate the next nonempty slice without an unbounded count.
export const latestManagerEvent = (
  base: string,
  key: Redacted.Redacted,
  from: number,
  to: number,
  timeout: number
) =>
  analytics(
    base,
    key,
    {
      from_ms: from,
      to_ms: to,
      include: { drilldown_preview: { from_ms: from, to_ms: to, limit: 1 } },
    },
    timeout,
    (json) =>
      json.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.Struct({ drilldown_preview: Page.fields.events })
          )
        ),
        Effect.map(
          ({ drilldown_preview }) => drilldown_preview.items[0]?.timestamp_ms
        ),
        Effect.filterOrFail(
          (at) => at === undefined || (at >= from && at < to),
          invalid
        ),
        Effect.mapError(invalid)
      )
  );
