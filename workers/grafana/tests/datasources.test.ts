// Data sources, and running a query as a panel would.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { Effect, Schema } from "effect";
import type { FunctionSpec } from "iii-effect";
import { call, CallFailed } from "iii-effect";
import { test } from "vitest";

import {
  listDatasources,
  queryDatasource,
  runQuery,
  ServiceRefused,
} from "../src/contracts.ts";
import { grafana as description } from "../src/service.ts";
import { gated, once } from "./gate.ts";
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

/** A Grafana whose data source is of this kind, and whose query fails so. */
const failing = (type: string, error: string) =>
  grafana({
    "GET /api/datasources/uid/prom": ok({ name: "Prom", type, uid: "prom" }),
    "POST /api/ds/query": {
      body: { results: { A: { error, frames: [], status: 400 } } },
      status: 400,
    },
  });

test("a query that fails says why in the data source's own words where its kind is known", async () => {
  const errors = [
    'bad_data: 1:6: parse error: unexpected "]"',
    'execution: found duplicate series for the match group {job="a"}',
    "maximum of series (500) reached for a single query",
    "You have an error in your SQL syntax near 'form t'",
  ];
  const read = await Promise.all(
    errors.map(async (error) => {
      const { run } = failing("prometheus", error);
      return await run(
        call(queryDatasource, { datasource: "prom", expr: "up" })
      );
    })
  );
  assert.deepEqual(
    read.map((one) =>
      one._tag === "Success" ? one.success.error : one.failure
    ),
    errors
  );
  const { run } = failing(
    "loki",
    'Get "https://ada:VVV@example.com/a?token=VVV": connection refused'
  );
  const reached = await run(
    call(queryDatasource, { datasource: "prom", expr: "up" })
  );
  assert.ok(reached._tag === "Success");
  assert.equal(
    reached.success.error,
    'Get "https://[blank]@example.com/a?token=[blank]": connection refused'
  );
});

test("an unknown kind's error is said again from what is known of it", async () => {
  const { run } = failing("some-plugin", "request with VVV failed");
  const result = await run(
    call(queryDatasource, { datasource: "prom", expr: "up", rows: 10 })
  );
  assert.ok(result._tag === "Success");
  assert.match(result.success.error ?? "", /a person reads it in Grafana/u);
});

test("a query that holds the mark of a read is not sent", async () => {
  const { run, sent } = grafana({});
  const result = await run(
    call(queryDatasource, { datasource: "prom", expr: '{a="[blank]"}' })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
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

const saysItReads = Schema.is(Schema.Struct({ reads: Schema.Literal(true) }));
/** How a query ends that connect does not answer, and whether connect was told that it only reads. */
const unheard = async <I, O, E>(query: FunctionSpec<I, O, E>, input: I) => {
  const told: boolean[] = [];
  const { run } = grafana(
    { "GET /api/datasources/uid/pg": ok({ name: "Platform", uid: "pg" }) },
    gated,
    {
      intercept: ({ functionId, payload }, proceed) => {
        if (
          functionId !== "connect::request" ||
          !JSON.stringify(payload).includes("/api/ds/query")
        ) {
          return proceed;
        }
        told.push(saysItReads(payload));
        return Effect.fail(
          new CallFailed({ code: "TIMEOUT", functionId, message: "too late" })
        );
      },
      service: description.service,
    }
  );
  const result = await run(once(query, input));
  assert.ok(result._tag === "Failure");
  return { said: JSON.stringify(result.failure), told };
};

test("a query a person approved may have run when connect did not answer, and one that reads says nothing of it", async () => {
  const approved = await unheard(runQuery, {
    datasource: "pg",
    datasourceName: "Platform",
    model: { rawSql: "delete from jobs" },
  });
  assert.match(approved.said, /Nobody can tell whether the change was made/u);
  assert.deepEqual(approved.told, [false]);
  const read = await unheard(queryDatasource, { datasource: "pg", expr: "up" });
  assert.doesNotMatch(read.said, /change/u);
  assert.deepEqual(read.told, [true]);
});
