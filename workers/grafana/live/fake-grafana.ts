// A stand-in Grafana on this machine, answering the requests the worker sends the way Grafana's
// HTTP API does, for proving the worker through a real engine and connect before any Grafana is
// connected. It accepts one token, FAKE_GRAFANA_TOKEN, and refuses anything else with 401, so a
// call that succeeds proves connect added the key.
//   FAKE_GRAFANA_TOKEN=… [FAKE_GRAFANA_NAME=…] node workers/grafana/live/fake-grafana.ts [port]
// It keeps what was written (annotations, silences) in memory and prints one line per request.
import { on, once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Schema } from "effect";

const token = process.env.FAKE_GRAFANA_TOKEN ?? "";
if (token === "") {
  console.error("FAKE_GRAFANA_TOKEN must be set");
  process.exit(2);
}
const port = Number(process.argv[2] ?? "39300");
// What this Grafana calls its dashboards, so two of them can be told apart.
const name = process.env.FAKE_GRAFANA_NAME ?? "API";

const annotations: Record<string, unknown>[] = [
  {
    dashboardUID: "api",
    id: 1,
    login: "deployer",
    panelId: 0,
    tags: ["deploy"],
    text: "v2.4.0",
    time: 1_796_700_000_000,
    timeEnd: 1_796_700_000_000,
  },
];
const silences = new Map<string, unknown>();
// Pending invitations: code to email.
const invites = new Map<string, string>();
const Fields = Schema.Record(Schema.String, Schema.Unknown);
const Queries = Schema.Struct({
  queries: Schema.Array(
    Schema.Struct({ expr: Schema.optionalKey(Schema.String) })
  ),
});

const dashboard = {
  dashboard: {
    panels: [
      {
        datasource: { type: "prometheus", uid: "prom" },
        id: 1,
        targets: [{ expr: "sum(rate(http_requests_total[5m]))", refId: "A" }],
        title: "Requests",
        type: "timeseries",
      },
      {
        collapsed: true,
        id: 2,
        panels: [
          {
            datasource: { type: "loki", uid: "loki" },
            id: 3,
            targets: [{ expr: '{app="api"} |= "error"', refId: "A" }],
            title: "Errors",
            type: "logs",
          },
        ],
        title: "Logs",
        type: "row",
      },
    ],
    tags: ["api"],
    templating: { list: [] },
    time: { from: "now-6h", to: "now" },
    title: name,
    uid: "api",
    version: 3,
  },
  meta: { folderTitle: "Platform", folderUid: "platform", url: "/d/api/api" },
};

type Handler = (url: URL, body: unknown) => [number, unknown];

const routes: Record<string, Handler> = {
  "DELETE /api/alertmanager/grafana/api/v2/silence/": (url) => {
    const id = url.pathname.split("/").at(-1) ?? "";
    return silences.delete(id)
      ? [200, { message: "silence deleted" }]
      : [404, { message: "silence not found" }];
  },
  "GET /api/alertmanager/grafana/api/v2/alerts": () => [
    200,
    [
      {
        annotations: { summary: "p99 above 1s" },
        endsAt: "2026-12-08T12:00:00Z",
        fingerprint: "a1",
        generatorURL: "/alerting/grafana/high-latency/view",
        labels: { alertname: "High latency", severity: "page" },
        startsAt: "2026-12-08T10:00:00Z",
        status: {
          inhibitedBy: [],
          silencedBy: [...silences.keys()],
          state: silences.size > 0 ? "suppressed" : "active",
        },
      },
    ],
  ],
  "GET /api/annotations": () => [200, annotations],
  "GET /api/dashboards/uid/api": () => [200, dashboard],
  "GET /api/datasources": () => [
    200,
    [
      {
        id: 1,
        isDefault: true,
        name: "Prometheus",
        type: "prometheus",
        uid: "prom",
      },
      { id: 2, isDefault: false, name: "Loki", type: "loki", uid: "loki" },
    ],
  ],
  "GET /api/prometheus/grafana/api/v1/rules": () => [
    200,
    {
      data: {
        groups: [
          {
            file: "Platform",
            name: "api",
            rules: [
              {
                alerts: [{ state: "Alerting" }],
                health: "ok",
                labels: { severity: "page" },
                name: "High latency",
                query:
                  "histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket[5m])) by (le)) > 1",
                state: "firing",
                type: "alerting",
                uid: "high-latency",
              },
            ],
          },
        ],
      },
      status: "success",
    },
  ],
  "GET /api/search": () => [
    200,
    [
      {
        folderTitle: "Platform",
        folderUid: "platform",
        tags: ["api"],
        title: name,
        type: "dash-db",
        uid: "api",
        url: "/d/api/api",
      },
    ],
  ],
  "PATCH /api/org/invites/": (url) => {
    const code = url.pathname.split("/").at(-2) ?? "";
    return invites.delete(code)
      ? [200, { message: "Invite revoked" }]
      : [404, { message: "Invite not found" }];
  },
  "GET /api/org/invites": () => [
    200,
    [...invites.entries()].map(([code, email]) => ({
      code,
      email,
      emailSent: true,
      role: "Viewer",
      url: `http://127.0.0.1:${port}/invite/${code}`,
    })),
  ],
  "GET /api/v1/provisioning/contact-points": () => [
    200,
    [
      {
        disableResolveMessage: false,
        name: "ops",
        settings: { recipient: "#ops", url: "[REDACTED]" },
        type: "slack",
        uid: "ops",
      },
    ],
  ],
  "POST /api/org/invites": (_url, body) => {
    const { loginOrEmail } = Schema.decodeUnknownSync(
      Schema.Struct({ loginOrEmail: Schema.String })
    )(body);
    invites.set(`code-${invites.size + 1}`, loginOrEmail);
    return [200, { message: `Sent invite to ${loginOrEmail}` }];
  },
  "GET /api/folders": () => [
    200,
    [{ id: 1, title: "Platform", uid: "platform" }],
  ],
  "GET /api/frontend/settings": () => [200, { rendererAvailable: false }],
  "GET /api/user": () => [
    200,
    {
      isGrafanaAdmin: false,
      login: "sa-1-agents",
      name: "agents",
      orgId: 1,
      uid: "service-account:1",
    },
  ],
  "GET /api/v1/provisioning/alert-rules/high-latency": () => [
    200,
    {
      condition: "C",
      data: [
        {
          datasourceUid: "prom",
          model: {
            expr: "histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))",
            refId: "A",
          },
          refId: "A",
        },
        {
          datasourceUid: "__expr__",
          model: { expression: "A", refId: "C", type: "threshold" },
          refId: "C",
        },
      ],
      folderUID: "platform",
      for: "5m",
      labels: { severity: "page" },
      ruleGroup: "api",
      title: "High latency",
      uid: "high-latency",
    },
  ],
  "POST /api/alertmanager/grafana/api/v2/silences": (_url, body) => {
    const id = `silence-${silences.size + 1}`;
    silences.set(id, body);
    return [202, { silenceID: id }];
  },
  "POST /api/annotations": (_url, body) => {
    const id = annotations.length + 1;
    annotations.push({ ...Schema.decodeUnknownSync(Fields)(body), id });
    return [200, { id, message: "Annotation added" }];
  },
  "POST /api/ds/query": (_url, body) => {
    const [query] = Schema.decodeUnknownSync(Queries)(body).queries;
    if (query?.expr?.includes("(]") === true) {
      return [
        400,
        {
          results: {
            A: { error: "bad_data: parse error", frames: [], status: 400 },
          },
        },
      ];
    }
    return [
      200,
      {
        results: {
          A: {
            frames: [
              {
                data: {
                  values: [
                    [1_796_700_000_000, 1_796_700_060_000, 1_796_700_120_000],
                    [12.5, 13, 12.75],
                  ],
                },
                schema: {
                  fields: [
                    { name: "Time", type: "time" },
                    { labels: { job: "api" }, name: "Value", type: "number" },
                  ],
                  refId: "A",
                },
              },
            ],
            status: 200,
          },
        },
      },
    ];
  },
};

const route = (method: string, url: URL): Handler | undefined =>
  routes[`${method} ${url.pathname}`] ??
  Object.entries(routes).find(
    ([key]) => key.endsWith("/") && `${method} ${url.pathname}`.startsWith(key)
  )?.[1];

const reply = async (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const method = request.method ?? "GET";
  const raw = await text(request);
  const [status, body] =
    request.headers.authorization === `Bearer ${token}`
      ? (route(method, url)?.(
          url,
          raw === "" ? undefined : JSON.parse(raw)
        ) ?? [404, { message: "Not found" }])
      : [401, { message: "Invalid API key" }];
  console.log(`${status} ${method} ${url.pathname}${url.search}`);
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const server = createServer();
server.listen(port, "127.0.0.1");
await once(server, "listening");
console.log(`fake Grafana on http://127.0.0.1:${port}`);
const answer = async (request: IncomingMessage, response: ServerResponse) => {
  try {
    await reply(request, response);
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
};

for await (const [request, response] of on(server, "request")) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the request event carries
  const pair = [request, response] as [IncomingMessage, ServerResponse];
  // Not awaited, so one slow request does not hold up the next.
  void answer(...pair);
}
