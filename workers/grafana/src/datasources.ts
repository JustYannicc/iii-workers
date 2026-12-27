import { request, ServiceUnavailable } from "connect/contracts";
import { ServiceRefused, statusMeant, unansweredMeant } from "connect/service";
// Data sources, and running a query against one as a panel would (POST /api/ds/query).
import { Effect, Predicate, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { queryOf } from "./change-contracts.ts";
import type { QueryRange } from "./contracts.ts";
import { listDatasources, queryDatasource, runQuery } from "./contracts.ts";
import { exactly, isDatasource } from "./held.ts";
import { KNOWN_KINDS } from "./query-fields.ts";
import { errorSaid, textWithout } from "./secret-names.ts";
import { grafana } from "./service.ts";
import { settings } from "./settings.ts";

const RawDatasource = Schema.Struct({
  isDefault: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  type: Schema.String,
  uid: Schema.String,
});

export const listDatasourcesLive = implement(listDatasources, ({ account }) =>
  Effect.gen(function* listDatasourcesHandler() {
    const log = yield* EvlogLogger;
    const found = yield* grafana
      .send({ account, method: "GET", path: "/api/datasources" })
      .pipe(grafana.as(Schema.Array(RawDatasource)));
    log.set({ grafana: { datasources: found.length } });
    return {
      datasources: found.map(({ isDefault, name, type, uid }) => ({
        isDefault: isDefault ?? false,
        name,
        type,
        uid,
      })),
    };
  })
);

const RawField = Schema.Struct({
  labels: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.String))
  ),
  name: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
});
const RawFrame = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Struct({
      values: Schema.optionalKey(Schema.Array(Schema.Array(Schema.Unknown))),
    })
  ),
  schema: Schema.optionalKey(
    Schema.Struct({
      fields: Schema.optionalKey(Schema.Array(RawField)),
      name: Schema.optionalKey(Schema.String),
    })
  ),
});
const Answer = Schema.Struct({
  results: Schema.Record(
    Schema.String,
    Schema.Struct({
      error: Schema.optionalKey(Schema.String),
      frames: Schema.optionalKey(Schema.Array(RawFrame)),
    })
  ),
});

/** A frame as columns, at most `rows` rows of it. */
const frameOf = (raw: typeof RawFrame.Type, rows: number) => {
  const columns = raw.data?.values ?? [];
  const has = Math.max(0, ...columns.map((column) => column.length));
  const name = raw.schema?.name;
  return {
    fields: (raw.schema?.fields ?? []).map((field, index) => ({
      ...(field.labels === undefined || field.labels === null
        ? {}
        : { labels: field.labels }),
      name: field.name ?? `field ${index + 1}`,
      type: field.type ?? "other",
    })),
    ...(name === undefined || name === "" ? {} : { name }),
    rows: has,
    truncated: has > rows,
    values: columns.map((column) => column.slice(0, rows)),
  };
};

/**
 * read: a query that only reads. exactly: one a person approved, which may change data: no redirect
 * is followed, and after one nobody can say whether it ran.
 */
type How = "read" | "exactly";

// Grafana answers a query that failed with HTTP 400 and the reason inside the result, so this one
// call reads the answer whatever its status, where the kit's send keeps only 2xx answers.
const send = Effect.fn("grafana.query.send")(function* send(
  account: string | undefined,
  body: unknown,
  how: How
) {
  const log = yield* EvlogLogger;
  const asked = {
    ...(account === undefined ? {} : { account }),
    body,
    method: "POST" as const,
    path: "/api/ds/query",
    service: grafana.id,
  };
  const response = yield* call(
    request,
    how === "exactly"
      ? { ...asked, redirects: "none" }
      : { ...asked, reads: true }
  ).pipe(
    Effect.catchTags({
      CallFailed: (failure) =>
        Effect.fail(
          new ServiceUnavailable({
            reason:
              how === "exactly"
                ? unansweredMeant(failure, "POST")
                : `connect did not answer: ${failure.message}`,
            service: grafana.id,
          })
        ),
      // Connect refuses this to a worker that may not send for the service, and this one is the
      // service's own: a fault, as in connect's kit.
      NotOwner: Effect.die,
      RequestRefused: Effect.die,
      UnknownService: Effect.die,
    })
  );
  log.set({
    grafana: { account: response.account, status: response.status },
  });
  if (how === "exactly" && response.redirect === undefined) {
    return yield* new ServiceUnavailable({
      reason:
        "connect is older than this worker and may have followed a redirect, so its answer is not passed on. The query may have run. Update connect.",
      service: grafana.id,
    });
  }
  const ok = response.status >= 200 && response.status < 300;
  const withResults =
    response.status === 400 && Predicate.hasProperty(response.body, "results");
  if (!ok && !withResults) {
    // Grafana's own message may echo the query, so only the status is passed on, as the kit
    // passes a refusal on.
    return yield* new ServiceRefused({
      reason: statusMeant(
        response.status,
        how === "exactly" ? "POST" : "GET",
        response.headers
      ),
      service: grafana.service.name,
      status: response.status,
    });
  }
  return response.body;
});

const Kind = Schema.Struct({ type: Schema.String });
/**
 * Why a query failed: in its own words where the data source is of a known kind, for those are what helps
 * to mend it, and otherwise said again from what is known of them.
 */
const errorOf = (
  { account, datasource }: typeof QueryRange.Type,
  error: string
) =>
  exactly({
    account,
    method: "GET",
    params: { uid: datasource },
    path: "/api/datasources/uid/{uid}",
  }).pipe(
    grafana.as(Kind),
    Effect.match({
      onFailure: () => errorSaid(error),
      onSuccess: ({ type }) =>
        KNOWN_KINDS.has(type) ? textWithout(error) : errorSaid(error),
    })
  );

const REF = "A";

/** Run one query and return its result, at most `frames` frames of at most `rows` rows. */
const runOne = Effect.fn("grafana.query")(function* runOne(
  input: typeof QueryRange.Type,
  query: Readonly<Record<string, unknown>>,
  how: How
) {
  const log = yield* EvlogLogger;
  const { queryRows } = yield* settings.get;
  const rows = input.rows ?? queryRows;
  const most = input.frames ?? 50;
  const { results } = yield* send(
    input.account,
    {
      from: input.from ?? "now-1h",
      queries: [
        {
          ...query,
          datasource: { uid: input.datasource },
          // No more points than are returned: the step widens to cover the whole range.
          maxDataPoints: input.maxDataPoints ?? rows,
          refId: REF,
        },
      ],
      to: input.to ?? "now",
    },
    how
  ).pipe(grafana.as(Answer));
  const result = results[REF] ?? {};
  const all = result.frames ?? [];
  const frames = all.slice(0, most).map((frame) => frameOf(frame, rows));
  log.set({
    grafana: {
      datasource: input.datasource,
      failed: result.error !== undefined,
      frameCount: all.length,
      rows: frames.reduce((sum, frame) => sum + frame.rows, 0),
    },
  });
  return {
    ...(result.error === undefined
      ? {}
      : { error: yield* errorOf(input, result.error) }),
    frameCount: all.length,
    frames,
    refId: REF,
  };
});

export const queryDatasourceLive = implement(
  queryDatasource,
  ({ expr, instant, ...input }) =>
    runOne(
      input,
      {
        expr,
        // Prometheus reads instant and range, Loki reads queryType.
        ...(instant === undefined
          ? {}
          : {
              instant,
              queryType: instant ? "instant" : "range",
              range: !instant,
            }),
      },
      "read"
    )
);

export const runQueryLive = implement(
  runQuery,
  ({ datasourceName, model, ...input }) =>
    Effect.gen(function* runQueryHandler() {
      yield* requirePersonApproval(runQuery);
      yield* isDatasource(input.account, input.datasource, datasourceName);
      return yield* runOne(input, queryOf(model), "exactly");
    })
);
