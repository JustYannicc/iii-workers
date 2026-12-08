// Finding dashboards, and reading one down to the queries behind its panels.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import { getDashboard, searchDashboards } from "../src/contracts.ts";
import { grafana, ok } from "./harness.ts";

await test("search asks for dashboards only, and names each one's folder", async () => {
  const { run, sent } = grafana({
    "GET /api/search": ok([
      {
        folderTitle: "Platform",
        folderUid: "f1",
        id: 7,
        isStarred: true,
        tags: ["api"],
        title: "API",
        type: "dash-db",
        uid: "api",
        url: "/d/api/api",
      },
      {
        title: "Overview",
        type: "dash-db",
        uid: "overview",
        url: "/d/overview/overview",
      },
    ]),
  });
  const result = await run(
    call(searchDashboards, { account: "ops", query: "api", tag: "prod" })
  );
  assert.deepEqual(sent, [
    {
      account: "ops",
      method: "GET",
      path: "/api/search",
      query: { limit: "50", query: "api", tag: "prod", type: "dash-db" },
      service: "grafana",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.dashboards, [
    {
      folder: { title: "Platform", uid: "f1" },
      starred: true,
      tags: ["api"],
      title: "API",
      uid: "api",
      url: "/d/api/api",
    },
    {
      starred: false,
      tags: [],
      title: "Overview",
      uid: "overview",
      url: "/d/overview/overview",
    },
  ]);
});

const dashboard = {
  dashboard: {
    panels: [
      {
        datasource: { type: "prometheus", uid: "prom" },
        id: 1,
        targets: [
          { expr: "rate(http_requests_total[5m])", refId: "A" },
          {
            datasource: { type: "prometheus", uid: "prom2" },
            expr: "up",
            hide: true,
            refId: "B",
          },
        ],
        title: "Requests",
        type: "timeseries",
      },
      { collapsed: false, id: 2, panels: [], title: "Logs", type: "row" },
      {
        datasource: "Loki",
        id: 3,
        targets: [{ expr: '{app="api"} |= "error"', refId: "A" }],
        title: "Errors",
        type: "logs",
      },
      {
        collapsed: true,
        id: 4,
        panels: [
          {
            datasource: { uid: "$ds" },
            id: 5,
            targets: [{ rawSql: "select 1", refId: "A" }],
            title: "Rows",
            type: "table",
          },
        ],
        title: "Database",
        type: "row",
      },
    ],
    tags: ["api"],
    templating: {
      list: [
        {
          current: { text: ["prod", "staging"], value: ["prod", "staging"] },
          name: "env",
          query: { query: "label_values(env)", refId: "V" },
          type: "query",
        },
        { name: "ds", query: "prometheus", type: "datasource" },
      ],
    },
    time: { from: "now-1h", to: "now" },
    title: "API",
    uid: "api",
    version: 12,
  },
  meta: { folderTitle: "Platform", folderUid: "f1", url: "/d/api/api" },
};

await test("reading a dashboard lists every panel with its queries, rows opened up", async () => {
  const { run, sent } = grafana({
    "GET /api/dashboards/uid/api": ok(dashboard),
  });
  const result = await run(call(getDashboard, { uid: "api" }));
  assert.equal(sent[0]?.path, "/api/dashboards/uid/api");
  assert.ok(result._tag === "Success");
  const { panels, variables, ...rest } = result.success;
  assert.deepEqual(rest, {
    folder: { title: "Platform", uid: "f1" },
    tags: ["api"],
    time: { from: "now-1h", to: "now" },
    title: "API",
    uid: "api",
    url: "/d/api/api",
    version: 12,
  });
  assert.deepEqual(
    panels.map(({ id, queries, row }) => ({
      id,
      queries: queries.map(({ datasource, expr, hidden, refId }) => ({
        datasource,
        expr,
        hidden,
        refId,
      })),
      row,
    })),
    [
      {
        id: 1,
        queries: [
          {
            datasource: { type: "prometheus", uid: "prom" },
            expr: "rate(http_requests_total[5m])",
            hidden: false,
            refId: "A",
          },
          {
            datasource: { type: "prometheus", uid: "prom2" },
            expr: "up",
            hidden: true,
            refId: "B",
          },
        ],
        row: undefined,
      },
      {
        id: 3,
        queries: [
          {
            datasource: { name: "Loki" },
            expr: '{app="api"} |= "error"',
            hidden: false,
            refId: "A",
          },
        ],
        row: "Logs",
      },
      {
        id: 5,
        queries: [
          {
            datasource: { uid: "$ds" },
            expr: "select 1",
            hidden: false,
            refId: "A",
          },
        ],
        row: "Database",
      },
    ]
  );
  assert.deepEqual(panels[0]?.queries[0]?.model, {
    expr: "rate(http_requests_total[5m])",
    refId: "A",
  });
  assert.deepEqual(variables, [
    {
      current: "prod, staging",
      name: "env",
      query: "label_values(env)",
      type: "query",
    },
    { name: "ds", query: "prometheus", type: "datasource" },
  ]);
});

await test("asking for one panel returns only it", async () => {
  const { run } = grafana({ "GET /api/dashboards/uid/api": ok(dashboard) });
  const result = await run(call(getDashboard, { panel: 5, uid: "api" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.panels.map(({ id, title }) => ({ id, title })),
    [{ id: 5, title: "Rows" }]
  );
});

await test("a dashboard at the top has no folder, a library panel says so, and old rows are read", async () => {
  const { run } = grafana({
    "GET /api/dashboards/uid/old": ok({
      dashboard: {
        panels: [{ id: 9, libraryPanel: { name: "Shared CPU", uid: "lib1" } }],
        rows: [
          {
            panels: [
              {
                datasource: "Graphite",
                id: 1,
                targets: [{ refId: "A", target: "servers.*.cpu" }],
                title: "CPU",
                type: "graph",
              },
            ],
            title: "Servers",
          },
        ],
        title: "Old",
        uid: "old",
      },
      meta: { folderTitle: "General", folderUid: "", url: "/d/old/old" },
    }),
  });
  const result = await run(call(getDashboard, { uid: "old" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.folder, undefined);
  assert.deepEqual(
    result.success.panels.map(({ id, libraryPanel, queries, row, title }) => ({
      id,
      libraryPanel,
      queries: queries.length,
      row,
      title,
    })),
    [
      {
        id: 9,
        libraryPanel: "lib1",
        queries: 0,
        row: undefined,
        title: "Shared CPU",
      },
      {
        id: 1,
        libraryPanel: undefined,
        queries: 1,
        row: "Servers",
        title: "CPU",
      },
    ]
  );
});
