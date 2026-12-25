// Which paths grafana::api::get reads without asking: those Grafana answers itself. The few another
// system has a part in and whose answer is known go to grafana::api::get-through, which asks; every
// other path is refused by both, whatever a person says. And what is secret in an answer is blank.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { API } from "../src/api-reads.ts";
import {
  apiGet,
  apiGetThrough,
  apiSend,
  describeApiGetThrough,
  describeApiSend,
  describeCreateAnnotation,
  describeCreateSilence,
  describeExpireSilence,
  describeRunQuery,
  expireSilence,
  runQuery,
} from "../src/contracts.ts";
import { LISTED } from "../src/known-answers.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import type { Has } from "./gate.ts";
import { answering, ok } from "./harness.ts";
import { HANDED_ON, KNOWN, POINTS } from "./refused-paths.ts";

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

/** What names the data source a path goes through, where it goes through one. */
const named = (path: string) =>
  /^\/api\/(?!access-control|plugins).*\/pg(?:\/|$)/u.test(path)
    ? { datasourceName: "Platform", path }
    : { path };

test("an answer another system has a part in is read by the function that asks alone, where it is known", async () => {
  const { run, sent } = answering(() => ok([]));
  const results = await Promise.all(
    KNOWN.map(async (path) => await run(call(apiGet, { path })))
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Failure", KNOWN[at]);
    assert.match(
      JSON.stringify(result.failure),
      /use grafana::api::get-through/u,
      KNOWN[at]
    );
  }
  assert.deepEqual(sent, []);
  for (const line of await linesOf(describeApiGetThrough, KNOWN.map(named))) {
    assert.match(line, /^Fetch .*\. It only reads/u);
  }
});

test("what another system answers, or what is not known, is refused by both, approved or not", async () => {
  const { run, sent } = answering(() => ok([]));
  const results = await Promise.all(
    HANDED_ON.map(async (path) => await run(call(apiGet, { path })))
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Failure", HANDED_ON[at]);
    assert.match(
      JSON.stringify(result.failure),
      /could be a credential/u,
      HANDED_ON[at]
    );
  }
  assert.deepEqual(sent, []);
  const lines = await linesOf(describeApiGetThrough, HANDED_ON.map(named));
  for (const [at, line] of lines.entries()) {
    assert.match(line, /^This will be refused: /u, HANDED_ON[at]);
  }
  // Approved, it is refused all the same, before anything is sent.
  const asked: string[] = [];
  const approved = await Promise.allSettled(
    HANDED_ON.map(
      async (path) =>
        await allowed(apiGetThrough, named(path), (request) => {
          asked.push(request.path);
          return ok({});
        })
    )
  );
  assert.deepEqual(
    approved.map(({ status }) => status),
    HANDED_ON.map(() => "rejected")
  );
  assert.deepEqual(asked, []);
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

test("a record's secrets are blank, and nothing else is", async () => {
  const kept = { jsonData: { httpMethod: "POST" }, name: "Shop", uid: "pg" };
  const source = { ...kept, basicAuthPassword: "p1", password: "p2" };
  const blank = { ...kept, basicAuthPassword: "[blank]", password: "[blank]" };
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
      meta: {
        publicDashboardAccessToken: "[blank]",
        publicDashboardEnabled: true,
      },
    }
  );
  // Wherever it stands, and whichever path answers it.
  assert.deepEqual(
    await read("/api/search", [{ share: [{ accessToken: "k", uid: "p1" }] }]),
    [{ share: [{ accessToken: "[blank]", uid: "p1" }] }]
  );
  assert.deepEqual(
    await read("/api/search", [{ lastNotifyAttemptError: "Post k: timeout" }]),
    [{ lastNotifyAttemptError: "It took too long." }]
  );
});

/** A Grafana whose data source pg is of this kind, and answers this. */
const behind =
  (type: string, body: Answer["body"]): Has =>
  (sent) =>
    ok(
      sent.path === "/api/datasources/uid/pg"
        ? { name: "Platform", type, uid: "pg" }
        : body
    );
const LABELS = "/api/datasources/uid/pg/resources/api/v1/labels";

test("a plugin's answer comes back as its known fields alone", async () => {
  const label = { data: ["job"], status: "success", token: "k1" };
  const cases = [
    [LABELS, "prometheus", label, { data: ["job"], status: "success" }],
    [
      "/api/datasources/uid/pg/resources/labels",
      "loki",
      label,
      { data: ["job"], status: "success" },
    ],
    [
      "/api/datasources/uid/pg/health",
      "some-plugin",
      {
        details: { url: "https://example.com/?k=k2" },
        message: "Get https://example.com/k3: refused",
        status: "OK",
      },
      { status: "OK" },
    ],
  ] as const;
  const ran = await Promise.all(
    cases.map(
      async ([path, type, body]) =>
        await allowed(apiGetThrough, named(path), behind(type, body))
    )
  );
  assert.deepEqual(
    ran.map(({ answer }) => answer),
    cases.map((one) => ({ body: one[3] }))
  );
});

test("an SLO comes back without the queries and alerts a person can write anything into", async () => {
  const slo = {
    description: "",
    name: "API",
    objectives: [{ value: 0.99, window: "28d" }],
    query: { type: "grafanaQueries" },
    uuid: "s1",
  };
  const ran = await allowed(
    apiGetThrough,
    { path: "/api/plugins/grafana-slo-app/resources/v1/slo" },
    () =>
      ok({
        slos: [
          {
            ...slo,
            alerting: { annotations: [{ key: "a", value: "k1" }] },
            query: { ...slo.query, grafanaQueries: { grafanaQueries: ["k2"] } },
          },
        ],
      })
  );
  assert.deepEqual(ran.answer, { body: { slos: [slo] } });
});

test("a data source of another kind, or another answer than the known one, hands back nothing", async () => {
  const other = await allowed(
    apiGetThrough,
    named(LABELS),
    behind("some-plugin", { data: ["k1"], status: "success" })
  );
  assert.deepEqual(
    [other.failure, other.paths],
    ["another_kind", ["GET /api/datasources/uid/pg"]]
  );
  const unlike = await allowed(
    apiGetThrough,
    named(LABELS),
    behind("prometheus", { data: { token: "k1" } })
  );
  assert.ok(unlike.failure !== undefined);
  assert.ok(!JSON.stringify(unlike).includes("k1"));
});

test("a data source by another name than the approved one is not asked", async () => {
  const ran = await allowed(
    apiGetThrough,
    { datasourceName: "Payroll", path: LABELS },
    behind("prometheus", { data: [] })
  );
  assert.deepEqual(
    [ran.failure, ran.paths],
    ["reads_otherwise", ["GET /api/datasources/uid/pg"]]
  );
});

const PAYROLL: Has = (sent) =>
  ok(
    sent.path === "/api/datasources/uid/12"
      ? { id: 40, name: "Payroll", uid: "12" }
      : { results: { A: { frames: [] } } }
  );

test("a query goes to the data source of the uid it names alone", async () => {
  const query = { datasource: "12", model: { rawSql: "select 1" } };
  const wrong = await allowed(
    runQuery,
    { ...query, datasourceName: "Shop" },
    PAYROLL
  );
  assert.deepEqual([wrong.failure, wrong.changes], ["reads_otherwise", []]);
  const right = await allowed(
    runQuery,
    { ...query, datasourceName: "Payroll" },
    PAYROLL
  );
  assert.equal(right.failure, undefined, right.said);
  assert.match(
    JSON.stringify(right.changes[0]?.body),
    /"datasource":\{"uid":"12"\}/u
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
          apiKey: "[blank]",
          connectionString: "[blank]",
          dbPwd: "[blank]",
          httpHeaderName1: "X-Key",
          httpHeaderValue1: "[blank]",
          keyPassphrase: "[blank]",
          nested: {
            clientSecret: "[blank]",
            tokenUri: "https://a.example.com",
          },
          tlsSkipVerify: true,
        },
        secureJsonFields: { apiKey: true },
        url: "https://[blank]@example.com/x",
      },
    ]
  );
});

test("an answer says where something was left out", async () => {
  const { run } = answering(() =>
    ok({ dashboard: { password: "k1", title: "Shop" } })
  );
  const result = await run(call(apiGet, { path: "/api/dashboards/uid/d1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    blanked: ["body.dashboard.password"],
    body: { dashboard: { password: "[blank]", title: "Shop" } },
  });
});

test("a key is blank wherever its name says so, and a page's next token is not one", async () => {
  assert.deepEqual(
    await read("/api/dashboards/uid/d1", {
      headers: { Accept: "text/csv", Authorization: "Bearer k1" },
      links: [
        { url: "https://example.com/x?var-key=shop&api_key=k2&from=now" },
        { url: "https://example.com/?token=k3" },
      ],
      panels: [{ groupKey: "job", password: "k4", valueKey: "x" }],
      rows: [
        { key: "X-Api-Key", value: "k5" },
        { name: "team", value: "shop" },
      ],
    }),
    {
      headers: { Accept: "text/csv", Authorization: "[blank]" },
      links: [
        { url: "https://example.com/x?var-key=shop&api_key=[blank]&from=now" },
        { url: "https://example.com/?token=[blank]" },
      ],
      panels: [{ groupKey: "job", password: "[blank]", valueKey: "x" }],
      rows: [
        { key: "X-Api-Key", value: "[blank]" },
        { name: "team", value: "shop" },
      ],
    }
  );
  assert.deepEqual(
    await read("/api/datasources/uid/pg", {
      jsonData: { customQueryParameters: "apikey=k1&max=5" },
      url: "https://example.com/api?key=k2",
    }),
    {
      jsonData: { customQueryParameters: "apikey=[blank]&max=5" },
      url: "https://example.com/api?key=[blank]",
    }
  );
  assert.deepEqual(
    await read("/api/prometheus/grafana/api/v1/rules", {
      data: { groupNextToken: "page2" },
    }),
    { data: { groupNextToken: "page2" } }
  );
});

test("a long text of what begins a parameter is read at once", async () => {
  const text = `${"?".repeat(200_000)}${"&a".repeat(100_000)}`;
  const started = performance.now();
  assert.deepEqual(await read("/api/search", [{ text }]), [{ text }]);
  assert.ok(performance.now() - started < 2000);
});

test("an export is read as JSON alone, whose keys have names", async () => {
  const { run, sent } = answering(() => ok({ groups: [] }));
  const path = "/api/v1/provisioning/alert-rules/export";
  const results = await Promise.all(
    [
      { path },
      { path, query: { format: "yaml" } },
      { path: "/api/ruler/grafana/api/v1/export/rules" },
      { path, query: { format: "json" } },
    ].map(async (input) => await run(call(apiGet, input)))
  );
  assert.deepEqual(
    results.map(({ _tag }) => _tag),
    ["Failure", "Failure", "Failure", "Success"]
  );
  assert.equal(sent.length, 1);
});

test("a path through a data source names it, plainly, or is refused", async () => {
  const lines = await linesOf(describeApiGetThrough, [
    { path: LABELS },
    { datasourceName: "Platform", path: LABELS.replace("pg", "p%67") },
    { path: LABELS.replace("uid", "%75id") },
    {
      datasourceName: "Platform",
      path: "/api/plugins/grafana-slo-app/resources/v1/slo",
    },
    { path: "/api/plugins/grafana-slo-app/resources/v1/slo/%zz" },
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

test("what holds the mark of a secret left out is not sent back, approved or not", async () => {
  const lines = [
    await lineOf(describeApiSend, {
      fields: { text: "See https://%5BBlank%5D@example.com" },
      method: "PATCH",
      now: { annotation: "Deploy" },
      path: "/api/annotations/7",
    }),
    await lineOf(describeRunQuery, {
      datasource: "pg",
      datasourceName: "Platform",
      model: { headers: [{ key: "Authorization", value: "[BLANK]" }] },
    }),
    await lineOf(describeCreateAnnotation, { text: "See [blank]" }),
    await lineOf(describeCreateSilence, {
      comment: "Upkeep",
      matchers: [{ name: "secret", value: "[blank]" }],
      minutes: 5,
    }),
  ];
  for (const line of lines) {
    assert.match(line, /^This will be refused: it holds \[blank\]/u);
  }
  assert.match(
    await lineOf(describeApiSend, {
      fields: { tags: ["deploy"] },
      method: "PATCH",
      now: { annotation: "Deploy", "its tags": '["?key=[blank]"]' },
      path: "/api/annotations/7",
    }),
    /^This will be refused: its tags hold \[blank\]/u
  );
});

const ANNOTATED: Has = (sent) =>
  ok(
    sent.method === "GET"
      ? { id: 7, tags: ["old"], text: "See https://example.com/?key=k1" }
      : {}
  );

test("an annotation whose text holds a key is changed and deleted by the text as it is read", async () => {
  const now = { annotation: "See https://example.com/?key=[blank]" };
  const path = "/api/annotations/7";
  assert.match(
    await lineOf(describeApiSend, { method: "DELETE", now, path }),
    /^Grafana: Delete the annotation "See https:\/\/example\.com\/\?key=\[blank\]" \(7\) \(\[blank\] is a part left out here\)\./u
  );
  const gone = await allowed(
    apiSend,
    { method: "DELETE", now, path },
    ANNOTATED
  );
  assert.deepEqual([gone.failure, gone.changes.length], [undefined, 1]);
  assert.doesNotMatch(JSON.stringify(gone.answer), /k1/u);
  const other = await allowed(
    apiSend,
    { method: "DELETE", now: { annotation: "See [blank]" }, path },
    ANNOTATED
  );
  assert.deepEqual([other.failure, other.changes], ["reads_otherwise", []]);
});

test("what a data source holds comes as it is, a label called secret too", async () => {
  const data = [{ __name__: "up", secret: "shop-tls" }];
  const ran = await allowed(
    apiGetThrough,
    named("/api/datasources/uid/pg/resources/api/v1/series"),
    behind("prometheus", { data, status: "success" })
  );
  assert.deepEqual(ran.answer, { body: { data, status: "success" } });
});

test("a silence on a label called secret ends by its id and all that is not left out", async () => {
  const silence = {
    comment: "See https://example.com/?token=k1",
    endsAt: "2026-12-26T00:00:00Z",
    id: "s1",
    matchers: [
      { isEqual: true, isRegex: false, name: "secret", value: "k2" },
      { isEqual: true, isRegex: false, name: "team", value: "shop" },
    ],
  };
  const has: Has = (sent) => ok(sent.method === "GET" ? silence : {});
  const { run } = answering(() => ok(silence));
  const seen = await run(
    call(apiGet, { path: "/api/alertmanager/grafana/api/v2/silence/s1" })
  );
  assert.doesNotMatch(JSON.stringify(seen), /k\d/u);
  const input = {
    comment_now: "See https://example.com/?token=[blank]",
    id: "s1",
    matchers_now: [
      { name: "secret", value: "[blank]" },
      { name: "team", value: "shop" },
    ],
  };
  assert.match(
    await lineOf(describeExpireSilence, input),
    /\(s1\) \(\[blank\] is a part left out here\) now: .*every alert whose "secret" is a value left out here and "team" is "shop"/u
  );
  assert.match(
    await lineOf(describeExpireSilence, {
      ...input,
      matchers_now: [{ name: "secret", regex: true, value: "[blank]" }],
    }),
    /what may be ALL ALERTS, those whose "secret" matches a value left out here/u
  );
  const ended = await allowed(expireSilence, input, has);
  assert.deepEqual([ended.failure, ended.changes.length], [undefined, 1]);
  assert.doesNotMatch(JSON.stringify(ended.answer), /k\d/u);
  const other = await allowed(
    expireSilence,
    {
      ...input,
      matchers_now: [
        { name: "secret", value: "[blank]" },
        { name: "team", value: "[blank]" },
      ],
    },
    has
  );
  assert.deepEqual([other.failure, other.changes], ["reads_otherwise", []]);
});

/** A path of a template of the lists, each part filled in. */
const filled = (template: string) => {
  const parts = {
    "{id}": "4",
    "{label}": "job",
    "{name}": "a",
    "{n}": "4",
    "{uid}": "pg",
  };
  let path = template;
  for (const [part, value] of Object.entries(parts)) {
    path = path.replaceAll(part, value);
  }
  return `/api/${path}`;
};

test("every path of the one list is read without asking, and every path of the other asks", async () => {
  const { run } = answering(() => ok({}));
  const own = API.map(filled);
  const answers = await Promise.all(
    own.map(
      async (path) =>
        await run(call(apiGet, { path, query: { format: "json" } }))
    )
  );
  assert.deepEqual(
    own.filter((_, at) => answers[at]?._tag !== "Success"),
    []
  );
  const others = LISTED.map(({ path }) => filled(path));
  const refused = await Promise.all(
    others.map(async (path) => await run(call(apiGet, { path })))
  );
  assert.ok(refused.every(({ _tag }) => _tag === "Failure"));
  for (const line of await linesOf(describeApiGetThrough, others.map(named))) {
    assert.match(line, /^Fetch .*\. It only reads/u);
  }
});
