// The handlers for how a branch is doing: its metrics over time and now, and Query Insights.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { underBranch } from "./paths.ts";
import {
  getInstantMetrics,
  getMetrics,
  getQueryMetrics,
  listQueries,
  listQueryErrors,
} from "./performance-contracts.ts";
import { lister, note, reader } from "./request.ts";
import {
  InstantMetrics,
  Metrics,
  QueryError,
  QueryPattern,
} from "./schemas.ts";

const readMetrics = reader(Metrics);
const readInstantMetrics = reader(InstantMetrics);
// Query Insights answers in a page's shape, always one page.
const queryPage = lister(QueryPattern);
const errorPage = lister(QueryError);

// PlanetScale takes several metric names as one comma-separated value.
const joined = (names: readonly string[] | undefined) => names?.join(",");

export const getMetricsLive = implement(
  getMetrics,
  ({ account, organization, database, branch, metrics, ...query }) => {
    const where = { branch, database, organization };
    return readMetrics({
      account,
      path: underBranch(where, "metrics"),
      query: { ...query, metrics: joined(metrics) },
      where,
    }).pipe(Effect.tap(({ series }) => note({ series: series.length })));
  }
);

export const getInstantMetricsLive = implement(
  getInstantMetrics,
  ({ account, metrics, ...where }) =>
    readInstantMetrics({
      account,
      path: underBranch(where, "metrics", "instant"),
      query: { metrics: joined(metrics) },
      where,
    })
);

export const getQueryMetricsLive = implement(
  getQueryMetrics,
  ({ account, organization, database, branch, metrics, ...query }) => {
    const where = { branch, database, organization };
    return readMetrics({
      account,
      path: underBranch(where, "metrics", "query"),
      query: { ...query, metrics: joined(metrics) },
      where,
    });
  }
);

export const listQueriesLive = implement(
  listQueries,
  ({ account, organization, database, branch, ...query }) => {
    const where = { branch, database, organization };
    return queryPage({
      account,
      path: underBranch(where, "insights"),
      query,
      where,
    }).pipe(Effect.map(({ items }) => ({ queries: items })));
  }
);

export const listQueryErrorsLive = implement(
  listQueryErrors,
  ({ account, organization, database, branch, ...query }) => {
    const where = { branch, database, organization };
    return errorPage({
      account,
      path: underBranch(where, "insights", "errors"),
      query,
      where,
    }).pipe(Effect.map(({ items }) => ({ errors: items })));
  }
);
