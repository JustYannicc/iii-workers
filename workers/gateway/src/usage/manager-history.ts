import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { createSecureContext } from "node:tls";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Data, Effect, Redacted, Schedule, Schema, Stream } from "effect";
import type * as Duration from "effect/Duration";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import { HistoryCaFile } from "../environment.ts";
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
      readonly bytes: number;
    };

export interface ManagerRequestBudget {
  readonly limit: number;
  pagesRead: number;
}

/** Asking again when Manager Plus is away: how often, how far apart, and what is said each time. */
export interface Patience {
  readonly every: Duration.Input;
  readonly say: (why: string) => Effect.Effect<void>;
  readonly times: number;
}

/** No answer, or one that says "not now": the only failures asking again can mend. */
class ManagerAway extends Data.TaggedError("ManagerAway")<{
  readonly message: string;
}> {}
const MAY_PASS = new Set([408, 429]);

export interface ManagerRequestPolicy {
  readonly patience?: Patience | undefined;
  readonly ca: string | undefined;
  readonly maxPageBytes: number;
  readonly budget: ManagerRequestBudget;
  readonly timeout: number;
}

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
const ManagerResponseSchema = Schema.Record(Schema.String, Schema.Unknown);
type ManagerResponse = typeof ManagerResponseSchema.Type;

export const managerBase = (url: string) =>
  new URL(url).href.replace(/\/+$/u, "").replace(/\/v0\/management$/u, "");

export const historyFailure = (message: string) =>
  new HistoryReadFailure({ message });

export const privateHttp = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })
  );

/** Read and validate the history-only CA file; failures leave other HTTP clients alone. */
export const loadHistoryCa = () =>
  Effect.gen(function* readHistoryCa() {
    const path = yield* HistoryCaFile;
    if (path === undefined) {
      return;
    }
    return yield* Effect.tryPromise({
      try: async () => await readFile(path, "utf-8"),
      catch: () =>
        historyFailure(
          "GATEWAY_HISTORY_CA_FILE could not be read; Manager Plus history is unavailable until the PEM file is readable."
        ),
    }).pipe(
      Effect.flatMap((pem) =>
        Effect.try({
          try: () => {
            if (
              (pem.match(/-----BEGIN CERTIFICATE-----/gu)?.length ?? 0) !== 1
            ) {
              throw new Error("Expected one PEM certificate");
            }
            createSecureContext({ ca: pem });
            return pem;
          },
          catch: () =>
            historyFailure(
              "GATEWAY_HISTORY_CA_FILE must contain one valid PEM root certificate."
            ),
        })
      )
    );
  });

export const managerRequestBudget = (limit: number): ManagerRequestBudget => ({
  limit,
  pagesRead: 0,
});

const consumeRequest = (budget: ManagerRequestBudget) =>
  Effect.suspend(() => {
    if (budget.pagesRead >= budget.limit) {
      return Effect.fail(
        historyFailure(
          `The Manager Plus history sync reached historyMaxPagesPerSync (${budget.limit} requests).`
        )
      );
    }
    budget.pagesRead += 1;
    return Effect.void;
  });

const managerHttp = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  ca: string | undefined
) => {
  const request = privateHttp(effect);
  if (ca === undefined) {
    return request;
  }
  return request.pipe(
    Effect.provide(NodeHttpClient.layerUndiciOptions({ connect: { ca } }))
  );
};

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

const jsonWithinLimit = (
  response: HttpClientResponse.HttpClientResponse,
  maxBytes: number
) =>
  Effect.gen(function* readJson() {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    yield* response.stream.pipe(
      Stream.runForEach((chunk) => {
        if (bytes + chunk.byteLength > maxBytes) {
          return Effect.fail(
            historyFailure(
              `CPA Manager Plus returned a history response larger than historyMaxPageBytes (${maxBytes} bytes).`
            )
          );
        }
        bytes += chunk.byteLength;
        chunks.push(chunk);
        return Effect.void;
      })
    );
    const json = yield* Effect.try({
      try: () => {
        const value: unknown = JSON.parse(
          Buffer.concat(chunks, bytes).toString("utf-8")
        );
        return value;
      },
      catch: () => historyFailure("CPA Manager Plus returned invalid JSON."),
    });
    const object = yield* Schema.decodeUnknownEffect(ManagerResponseSchema)(
      json
    ).pipe(
      Effect.mapError(() =>
        historyFailure("CPA Manager Plus returned an invalid JSON object.")
      )
    );
    return { json: object, bytes };
  });

const askAgain =
  (patience: Patience | undefined) =>
  <A, R>(self: Effect.Effect<A, HistoryReadFailure | ManagerAway, R>) =>
    (patience === undefined
      ? self
      : self.pipe(
          Effect.tapError((failure) =>
            failure._tag === "ManagerAway"
              ? patience.say(failure.message)
              : Effect.void
          ),
          Effect.retry({
            schedule: Schedule.spaced(patience.every),
            times: patience.times,
            while: (failure) => failure._tag === "ManagerAway",
          })
        )
    ).pipe(Effect.mapError(({ message }) => historyFailure(message)));

const analytics = <A>(
  base: string,
  key: Redacted.Redacted,
  body: AnalyticsRequest,
  policy: ManagerRequestPolicy,
  decode: (
    json: ManagerResponse,
    bytes: number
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
  return consumeRequest(policy.budget).pipe(
    Effect.andThen(
      managerHttp(
        HttpClient.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.gen(function* readAnswer() {
              const { status } = response;
              if (status === 401 || status === 403) {
                return null;
              }
              if (status < 200 || status >= 300) {
                const message = `CPA Manager Plus returned HTTP ${status}.`;
                return yield* status >= 500 || MAY_PASS.has(status)
                  ? new ManagerAway({ message })
                  : historyFailure(message);
              }
              const { bytes, json } = yield* jsonWithinLimit(
                response,
                policy.maxPageBytes
              );
              return yield* decode(json, bytes);
            })
          ),
          Effect.catchTag("HttpClientError", () =>
            Effect.fail(
              new ManagerAway({
                message: "The gateway could not reach CPA Manager Plus.",
              })
            )
          ),
          Effect.timeoutOrElse({
            duration: `${policy.timeout} seconds`,
            orElse: () =>
              Effect.fail(
                new ManagerAway({
                  message: "CPA Manager Plus did not answer in time.",
                })
              ),
          })
        ),
        policy.ca
      ).pipe(askAgain(policy.patience))
    )
  );
};

export const readManagerPage = (
  base: string,
  key: Redacted.Redacted,
  run: ImportRun,
  policy: ManagerRequestPolicy,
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
    policy,
    (json, bytes) => decodeEventPage(json, bytes, run, to, idKey)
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
  policy: ManagerRequestPolicy
) =>
  analytics(
    base,
    key,
    {
      from_ms: from,
      to_ms: to,
      include: { events_page: { limit: 1 } },
    },
    policy,
    (json) =>
      Schema.decodeUnknownEffect(DailyCount)(json).pipe(
        Effect.map(({ events }) => events.total_count),
        Effect.mapError(() =>
          historyFailure("CPA Manager Plus returned an invalid daily count.")
        )
      )
  );

const invalid = () =>
  historyFailure("CPA Manager Plus returned an invalid event page.");

const decodeEventPage = (
  json: ManagerResponse,
  bytes: number,
  run: ImportRun,
  to: number,
  idKey: HistoryKey
) =>
  Effect.gen(function* decodePage() {
    const { events } = yield* Schema.decodeUnknownEffect(Page)(json).pipe(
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
      bytes,
    } as const;
  });

// Manager Plus counts every events_page filter. A drilldown preview only reads the first row,
// so it can locate the next nonempty slice without an unbounded count.
export const latestManagerEvent = (
  base: string,
  key: Redacted.Redacted,
  from: number,
  to: number,
  policy: ManagerRequestPolicy
) =>
  analytics(
    base,
    key,
    {
      from_ms: from,
      to_ms: to,
      include: { drilldown_preview: { from_ms: from, to_ms: to, limit: 1 } },
    },
    policy,
    (json) =>
      Schema.decodeUnknownEffect(
        Schema.Struct({ drilldown_preview: Page.fields.events })
      )(json).pipe(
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
