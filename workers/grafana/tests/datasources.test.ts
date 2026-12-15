// Data sources, and running a query as a panel would.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  listDatasources,
  queryDatasource,
  runQuery,
  ServiceRefused,
} from "../src/contracts.ts";
import { grafana, ok } from "./harness.ts";

test("data sources are listed with the uid a query needs", async () => {
  const { run } = grafana({
    "GET /api/datasources": ok([
      {
        access: "proxy",
        id: 1,
        isDefault: true,
        name: "Prometheus",
        type: "prometheus",
        uid: "prom",
        url: "https://prometheus.example.com",
      },
      { id: 2, name: "Loki", type: "loki", uid: "loki" },
    ]),
  });
  const result = await run(call(listDatasources, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.datasources, [
    { isDefault: true, name: "Prometheus", type: "prometheus", uid: "prom" },
    { isDefault: false, name: "Loki", type: "loki", uid: "loki" },
  ]);
});

const frame = {
  data: {
    values: [
      [1000, 2000, 3000],
      [0.5, 0.75, 1],
    ],
  },
  schema: {
    fields: [
      { name: "Time", type: "time" },
      { labels: { job: "api" }, name: "Value", type: "number" },
    ],
    name: "rate",
    refId: "A",
  },
};

test("a query sends only its expr, and its frames come back as columns, cut to the rows setting", async () => {
  const { run, sent } = grafana({
    "POST /api/ds/query": ok({
      results: { A: { frames: [frame], status: 200 } },
    }),
  });
  const result = await run(
    call(queryDatasource, {
      datasource: "prom",
      expr: "rate(http_requests_total[5m])",
      from: "now-6h",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    from: "now-6h",
    queries: [
      {
        datasource: { uid: "prom" },
        expr: "rate(http_requests_total[5m])",
        maxDataPoints: 2,
        refId: "A",
      },
    ],
    to: "now",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    frameCount: 1,
    frames: [
      {
        fields: [
          { name: "Time", type: "time" },
          { labels: { job: "api" }, name: "Value", type: "number" },
        ],
        name: "rate",
        rows: 3,
        truncated: true,
        values: [
          [1000, 2000],
          [0.5, 0.75],
        ],
      },
    ],
    refId: "A",
  });
});

test("an instant query says so the way Prometheus and Loki each read it", async () => {
  const { run, sent } = grafana({
    "POST /api/ds/query": ok({ results: { A: { frames: [] } } }),
  });
  await run(
    call(queryDatasource, {
      datasource: "loki",
      expr: 'count_over_time({app="api"}[5m])',
      instant: true,
    })
  );
  assert.deepEqual(sent[0]?.body, {
    from: "now-1h",
    queries: [
      {
        datasource: { uid: "loki" },
        expr: 'count_over_time({app="api"}[5m])',
        instant: true,
        maxDataPoints: 2,
        queryType: "instant",
        range: false,
        refId: "A",
      },
    ],
    to: "now",
  });
});

test("an answer with more series than asked for returns the first ones and counts them all", async () => {
  const { run } = grafana({
    "POST /api/ds/query": ok({
      results: { A: { frames: [frame, frame, frame] } },
    }),
  });
  const result = await run(
    call(queryDatasource, {
      datasource: "prom",
      expr: "up",
      frames: 2,
      rows: 5,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.frameCount, 3);
  assert.equal(result.success.frames.length, 2);
  assert.equal(result.success.frames[0]?.truncated, false);
});

test("running a model sends it as it is, with the data source and range added", async () => {
  const { run, sent } = grafana({
    "POST /api/ds/query": ok({ results: { A: { frames: [] } } }),
  });
  const result = await run(
    call(runQuery, {
      datasource: "pg",
      model: { format: "table", rawSql: "select 1", refId: "Z" },
      to: "now-5m",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    from: "now-1h",
    queries: [
      {
        datasource: { uid: "pg" },
        format: "table",
        maxDataPoints: 2,
        rawSql: "select 1",
        refId: "A",
      },
    ],
    to: "now-5m",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { frameCount: 0, frames: [], refId: "A" });
});

test("a query Grafana refuses with a reason in its result returns that reason", async () => {
  const { run } = grafana({
    "POST /api/ds/query": {
      body: {
        results: {
          A: {
            error: 'bad_data: 1:6: parse error: unexpected "]"',
            frames: [],
            status: 400,
          },
        },
      },
      status: 400,
    },
  });
  const result = await run(
    call(queryDatasource, { datasource: "prom", expr: "rate(]", rows: 10 })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    error: 'bad_data: 1:6: parse error: unexpected "]"',
    frameCount: 0,
    frames: [],
    refId: "A",
  });
});

test("any other refusal is ServiceRefused with its status, not Grafana's message", async () => {
  const { run } = grafana({
    "POST /api/ds/query": {
      body: { message: "Data source not found" },
      status: 404,
    },
  });
  const result = await run(
    call(queryDatasource, { datasource: "gone", expr: "up" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Data source not found"));
});
