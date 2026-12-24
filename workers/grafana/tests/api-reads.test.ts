// Which paths grafana::api::get reads without asking: those Grafana answers itself. Everything it
// hands on, and everything not known, goes to grafana::api::get-through.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiGetThrough,
  describeApiGetThrough,
  runQuery,
} from "../src/contracts.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import type { Has } from "./gate.ts";
import { answering, ok } from "./harness.ts";
import { HANDED_ON, POINTS } from "./refused-paths.ts";

const OWN = [
  "/api/folders",
  "/api/folders/f1/permissions",
  "/api/dashboards/uid/d1",
  "/api/dashboards/uid/d1/versions/3",
  "/api/datasources",
  "/api/datasources/uid/pg",
  "/api/datasources/name/Billing%20DB",
  "/api/datasources/correlations",
  "/api/plugins",
  "/api/plugins/grafana-piechart-panel/settings",
  "/api/teams/search",
  "/api/serviceaccounts/4/tokens",
  "/api/v1/provisioning/policies",
  "/api/v1/rules/history",
  "/api/alertmanager/grafana/api/v2/silences",
  "/api/ruler/grafana/api/v1/rules",
  "/apis/dashboard.grafana.app/v1/namespaces/default/dashboards/d1",
  "/apis/",
];

test("what Grafana keeps is read without asking", async () => {
  const { run, sent } = answering(() => ok([]));
  const results = await Promise.all(
    OWN.map(async (path) => await run(call(apiGet, { path })))
  );
  assert.deepEqual(
    results.map(({ _tag }, at) => `${OWN[at] ?? ""} ${_tag}`),
    OWN.map((path) => `${path} Success`)
  );
  assert.equal(sent.length, OWN.length);
});

test("what Grafana hands on, or what is not known, is refused, naming the function that asks", async () => {
  const { run, sent } = answering(() => ok([]));
  const results = await Promise.all(
    HANDED_ON.map(async (path) => await run(call(apiGet, { path })))
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Failure", HANDED_ON[at]);
    assert.match(
      JSON.stringify(result.failure),
      /use grafana::api::get-through/u,
      HANDED_ON[at]
    );
  }
  assert.deepEqual(sent, []);
});

/** Where each path that is read without asking starts. */
const ROOTS = [
  ...new Set(
    OWN.flatMap((path) =>
      path.startsWith("/api/") ? [`/api/${path.split("/")[2] ?? ""}`] : []
    )
  ),
  "/api/access-control",
  "/api/admin",
  "/api/health",
  "/api/library-elements",
  "/api/licensing",
  "/api/live",
  "/api/org",
  "/api/orgs",
  "/api/playlists",
  "/api/prometheus/grafana",
  "/api/query-history",
  "/api/recording-rules",
  "/api/reports",
  "/api/search",
  "/api/user",
  "/api/users",
  "/api/v1/provisioning",
  "/apis/dashboard.grafana.app/v1/namespaces/default",
];

test("nothing invented under a path that is read is read too", async () => {
  const { run, sent } = answering(() => ok([]));
  const invented = ROOTS.flatMap((root) => [
    `${root}/mass-delete/now`,
    `${root}/mass-delete/now/x`,
  ]);
  const results = await Promise.all(
    invented.map(async (path) => await run(call(apiGet, { path })))
  );
  assert.deepEqual(
    invented.filter((_, at) => results[at]?._tag === "Success"),
    []
  );
  assert.deepEqual(sent, []);
});

const read = async (path: string, body: Answer["body"]) => {
  const { run } = answering(() => ok(body));
  const result = await run(call(apiGet, { path }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.body;
};

test("contact points are read with their own function alone", async () => {
  const { run, sent } = answering(() => ok([]));
  const results = await Promise.all(
    POINTS.map(async (path) => await run(call(apiGet, { path })))
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Failure", POINTS[at]);
    assert.match(
      JSON.stringify(result.failure),
      /read with grafana::contact-points::list/u
    );
  }
  assert.deepEqual(sent, []);
  const lines = await linesOf(
    describeApiGetThrough,
    POINTS.map((path) =>
      path.includes("/am/") ? { datasourceName: "Mimir", path } : { path }
    )
  );
  for (const line of lines) {
    assert.match(line, /^This will be refused: contact points are read with/u);
  }
});

test("a record's secrets are null, and nothing else is", async () => {
  const kept = { jsonData: { httpMethod: "POST" }, name: "Shop", uid: "pg" };
  const source = { ...kept, basicAuthPassword: "p1", password: "p2" };
  const blank = { ...kept, basicAuthPassword: null, password: null };
  assert.deepEqual(await read("/api/datasources", [source]), [blank]);
  assert.deepEqual(await read("/api/datasources/uid/pg", source), blank);
  assert.deepEqual(await read("/api/datasources/name/Shop", source), blank);
  assert.deepEqual(
    await read("/api/datasources/4", { ...source, password: "" }),
    {
      ...blank,
      password: "",
    }
  );
  assert.deepEqual(
    await read("/api/dashboards/uid/d1", {
      dashboard: { title: "Shop" },
      meta: { publicDashboardAccessToken: "k", publicDashboardEnabled: true },
    }),
    {
      dashboard: { title: "Shop" },
      meta: { publicDashboardAccessToken: null, publicDashboardEnabled: true },
    }
  );
  // Wherever it stands, and whichever path answers it.
  assert.deepEqual(
    await read("/api/search", [{ share: [{ accessToken: "k", uid: "p1" }] }]),
    [{ share: [{ accessToken: null, uid: "p1" }] }]
  );
  assert.deepEqual(
    await read("/api/search", [{ lastNotifyAttemptError: "Post k: timeout" }]),
    [{ lastNotifyAttemptError: null }]
  );
});

const TWO: Has = (sent) => {
  const byPath = new Map([
    ["/api/datasources/12", { id: 12, name: "Shop", uid: "shop" }],
    ["/api/datasources/uid/12", { id: 40, name: "Payroll", uid: "12" }],
  ]);
  return ok(byPath.get(sent.path) ?? { results: { A: { frames: [] } } });
};

test("a data source of number 12 is not taken for the one of uid 12", async () => {
  const query = { datasource: "12", model: { rawSql: "select 1" } };
  const wrong = await allowed(
    runQuery,
    { ...query, datasourceName: "Shop" },
    TWO
  );
  assert.deepEqual([wrong.failure, wrong.changes], ["reads_otherwise", []]);
  const right = await allowed(
    runQuery,
    { ...query, datasourceName: "Payroll" },
    TWO
  );
  assert.equal(right.failure, undefined, right.said);
  assert.match(
    JSON.stringify(right.changes[0]?.body),
    /"datasource":\{"uid":"12"\}/u
  );
  const byUid = "/api/datasources/proxy/uid/12/x";
  const byNumber = "/api/datasources/proxy/12/x";
  const through = await Promise.all(
    [
      { datasourceName: "Shop", path: byUid },
      { datasourceName: "Payroll", path: byNumber },
      { datasourceName: "Payroll", path: byUid },
      { datasourceName: "Shop", path: byNumber },
    ].map(async (input) => await allowed(apiGetThrough, input, TWO))
  );
  assert.deepEqual(
    through.map(({ failure, paths }) => [failure, paths]),
    [
      ["reads_otherwise", ["GET /api/datasources/uid/12"]],
      ["reads_otherwise", ["GET /api/datasources/12"]],
      [undefined, ["GET /api/datasources/uid/12", `GET ${byUid}`]],
      [undefined, ["GET /api/datasources/12", `GET ${byNumber}`]],
    ]
  );
});

test("a path where digits may be a uid or a number is refused", async () => {
  const lines = await Promise.all(
    ["/api/ruler/12/api/v1/rules", "/api/datasources/12/cache"].map(
      async (path) =>
        await lineOf(describeApiGetThrough, { datasourceName: "Shop", path })
    )
  );
  for (const line of lines) {
    assert.match(line, /^This will be refused: a data source named by digits/u);
  }
});

test("a data source under a name of its own kind, or a number not written plainly, is refused", async () => {
  const lines = await linesOf(describeApiGetThrough, [
    { path: "/api/datasources/proxy/+12/x" },
    { path: "/api/datasources/proxy/%2B12/x" },
    { path: "/api/datasources/+12/health" },
    { path: "/api/datasources/%0A12/x" },
    {
      path: "/apis/prometheus.datasource.grafana.app/v0alpha1/namespaces/default/datasources/pg/resource/x",
    },
  ]);
  for (const line of lines) {
    assert.match(
      line,
      /^This will be refused: it goes to a data source without naming it/u
    );
  }
});

test("a system's own configuration is refused behind a data source, whatever stands between", async () => {
  const ends = [
    "api/v1/alerts",
    "api/v1/status",
    "api/v1/status/config",
    "api/v2/status",
    "config",
    "configs/alertmanager",
    "multitenant_alertmanager/configs",
    "runtime_config/",
  ];
  const starts = [
    "/api/datasources/proxy/uid/am/",
    "/api/datasources/proxy/4/",
    "/api/datasources/uid/am/resources/",
    "/api/datasources/4/resources/",
  ];
  const paths = starts.flatMap((start) =>
    ends.flatMap((end) => [`${start}${end}`, `${start}alertmanager/x/${end}`])
  );
  const lines = await linesOf(
    describeApiGetThrough,
    [
      ...paths,
      "/api/datasources/proxy/uid/am/api/v2/%73tatus",
      "/api/datasources/proxy/uid/am/api/v2/%2573tatus",
      "/api/datasources/proxy/uid/am/API/v2/Status",
      "/api/datasources/proxy/uid/am/x%2Fconfig",
      "/api/datasources/proxy/uid/am/config%3Fx",
      "/api/datasources/proxy/uid/am/config%0A",
      "/api/datasources/proxy/uid/am/api/v2/status;x",
    ].map((path) => ({ datasourceName: "Mimir", path }))
  );
  for (const [at, line] of lines.entries()) {
    assert.match(
      line,
      /^This will be refused: a system's own configuration/u,
      paths[at]
    );
  }
  const fine = await linesOf(
    describeApiGetThrough,
    ["api/v1/labels", "api/v2/alerts", "api/v1/rules", "configs"].map(
      (end) => ({
        datasourceName: "Mimir",
        path: `/api/datasources/proxy/uid/am/${end}`,
      })
    )
  );
  for (const line of fine) {
    assert.match(line, /^Fetch /u);
  }
});

test("a Grafana behind a data source keeps its contact points too", async () => {
  const starts = [
    "/api/datasources/proxy/uid/am/",
    "/api/datasources/proxy/4/grafana/",
    "/api/datasources/uid/am/resources/",
  ];
  const ends = [
    "api/v1/provisioning/contact-points",
    "api/alertmanager/grafana/config/api/v1/receivers",
    "API/v1/provisioning/contact%252Dpoints/export",
    "apis/notifications.alerting.grafana.app/v0alpha1/namespaces/x/receivers",
    "api/org/invites",
    "api/dashboard/snapshots",
  ];
  const lines = await linesOf(
    describeApiGetThrough,
    starts.flatMap((start) =>
      ends.map((end) => ({
        datasourceName: "Mimir",
        path: `${start}${end}`,
      }))
    )
  );
  for (const line of lines) {
    assert.match(
      line,
      /^This will be refused: (?:contact points are read|this would hand)/u
    );
  }
});

test("a sign-in in an address and a key in a record's settings are blank, by name", async () => {
  assert.deepEqual(
    await read("/api/datasources", [
      {
        jsonData: {
          apiKey: "k1",
          connectionString: "AccountName=shop;AccountKey=k3",
          dbPwd: "k4",
          httpHeaderName1: "X-Key",
          httpHeaderValue1: "k5",
          keyPassphrase: "k6",
          nested: { clientSecret: "k2", tokenUri: "https://a.example.com" },
          tlsSkipVerify: true,
        },
        secureJsonFields: { apiKey: true },
        url: "https://ada:p@ss@example.com/x",
      },
    ]),
    [
      {
        jsonData: {
          apiKey: null,
          connectionString: null,
          dbPwd: null,
          httpHeaderName1: "X-Key",
          httpHeaderValue1: null,
          keyPassphrase: null,
          nested: { clientSecret: null, tokenUri: "https://a.example.com" },
          tlsSkipVerify: true,
        },
        secureJsonFields: { apiKey: true },
        url: "https://[blank]@example.com/x",
      },
    ]
  );
  const through = await allowed(
    apiGetThrough,
    { datasourceName: "Platform", path: "/api/datasources/proxy/uid/pg/x" },
    (sent) =>
      sent.path === "/api/datasources/uid/pg"
        ? ok({ name: "Platform", uid: "pg" })
        : ok({ line: "to https://ada:pw@example.com failed, ask a@b" })
  );
  assert.deepEqual(through.answer, {
    body: { line: "to https://[blank]@example.com failed, ask a@b" },
  });
});

test("a path through a data source names it, plainly, or is refused", async () => {
  const path = "/api/datasources/proxy/uid/pg/x";
  const lines = await Promise.all([
    lineOf(describeApiGetThrough, { path }),
    lineOf(describeApiGetThrough, {
      datasourceName: "Platform",
      path: "/api/datasources/proxy/uid/p%67/x",
    }),
    lineOf(describeApiGetThrough, {
      path: "/api/datasources/%70roxy/uid/pg/x",
    }),
    lineOf(describeApiGetThrough, {
      datasourceName: "Platform",
      path: "/api/gnet/plugins",
    }),
    lineOf(describeApiGetThrough, { path: "/api/gnet/%zz" }),
  ]);
  for (const line of lines) {
    assert.match(line, /^This will be refused: /u);
  }
});

test("a path longer than any of Grafana's is refused before it is read", async () => {
  const started = performance.now();
  const { run, sent } = answering(() => ok({}));
  const results = await Promise.all(
    [`/api/x/%${"25".repeat(500_000)}`, `/api/folders/${"f".repeat(2000)}`].map(
      async (path) => await run(call(apiGet, { path }))
    )
  );
  for (const result of results) {
    assert.equal(result._tag, "Failure");
  }
  // One as long as a path may be, encoded as often as that holds.
  await linesOf(describeApiGetThrough, [
    { path: `/api/x/%${"25".repeat(990)}` },
  ]);
  assert.deepEqual(sent, []);
  assert.ok(performance.now() - started < 2000);
});
