// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of every request, follow-ups included, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiGetThrough,
  getAlertRule,
  getDashboard,
  renderDashboard,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { gated, once } from "./gate.ts";
import { answering } from "./harness.ts";

// Grafana's answer: it has its image renderer, draws a PNG, and answers anything else with {}.
const answer = (sent: Sent): Answer => {
  if (sent.path === "/api/frontend/settings") {
    return { body: { rendererAvailable: true }, status: 200 };
  }
  if (sent.path.startsWith("/api/datasources/uid/")) {
    const uid = sent.path.split("/").at(-1);
    return { body: { name: "Prom", type: "prometheus", uid }, status: 200 };
  }
  return sent.path.startsWith("/render/")
    ? { body: "iVBORw0KGgo=", content_type: "image/png", status: 200 }
    : { body: {}, status: 200 };
};

// Uids are letters, digits, _ and - (connect/service's Id), so nothing in them needs encoding.
const UID = "Ops_dash-1";

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a dashboard",
    call(getDashboard, { account: "ops", uid: UID }),
    ["GET /api/dashboards/uid/Ops_dash-1"],
  ],
  [
    "getting one panel of a dashboard",
    call(getDashboard, { account: "ops", panel: 5, uid: UID }),
    ["GET /api/dashboards/uid/Ops_dash-1"],
  ],
  [
    "getting an alert rule",
    call(getAlertRule, { account: "ops", uid: UID }),
    ["GET /api/v1/provisioning/alert-rules/Ops_dash-1"],
  ],
  [
    "drawing a whole dashboard",
    call(renderDashboard, { account: "ops", uid: UID, whole: true }),
    [
      "GET /api/frontend/settings",
      "GET /render/d/Ops_dash-1/_?height=-1&timeout=25",
    ],
  ],
  [
    "drawing one panel",
    call(renderDashboard, {
      account: "ops",
      from: "now-1h",
      panel: 3,
      theme: "dark",
      to: "now",
      uid: UID,
      width: 800,
    }),
    [
      "GET /api/frontend/settings",
      "GET /render/d-solo/Ops_dash-1/_?from=now-1h&panelId=3&theme=dark&timeout=25&to=now&width=800",
    ],
  ],
  [
    "reading any API path",
    call(apiGet, {
      account: "ops",
      path: "/api/folders",
      query: { limit: "5", query: "Q3 plan/draft" },
    }),
    ["GET /api/folders?limit=5&query=Q3+plan%2Fdraft"],
  ],
  [
    "reading a data source's own answer, many segments deep",
    once(apiGetThrough, {
      account: "ops",
      datasourceName: "Prom",
      path: "/api/datasources/uid/prom/resources/api/v1/label/__name__/values",
      query: { "match[]": 'up{job="api"}' },
    }),
    [
      "GET /api/datasources/uid/prom",
      "GET /api/datasources/uid/prom/resources/api/v1/label/__name__/values?match%5B%5D=up%7Bjob%3D%22api%22%7D",
    ],
  ],
  [
    "reading a path the caller encoded, with an @ and a + as they are",
    call(apiGet, {
      account: "ops",
      path: "/api/library-elements/name/Q3%20plan%2Fdraft%20a.b+c@example.com",
    }),
    ["GET /api/library-elements/name/Q3%20plan%2Fdraft%20a.b+c@example.com"],
  ],
  [
    "reading under /apis",
    call(apiGet, {
      account: "ops",
      path: "/apis/dashboard.grafana.app/v1beta1/namespaces/default/dashboards/Ops_dash-1",
    }),
    [
      "GET /apis/dashboard.grafana.app/v1beta1/namespaces/default/dashboards/Ops_dash-1",
    ],
  ],
  [
    "reading a path that ends in a slash",
    once(apiGetThrough, {
      account: "ops",
      datasourceName: "Prom",
      path: "/api/datasources/uid/json/health/",
    }),
    ["GET /api/datasources/uid/json", "GET /api/datasources/uid/json/health/"],
  ],
  [
    "reading a path with letters beyond ASCII and brackets",
    call(apiGet, {
      account: "ops",
      path: "/api/datasources/name/Größe[eu]",
    }),
    ["GET /api/datasources/name/Gr%C3%B6%C3%9Fe%5Beu%5D"],
  ],
  [
    "reading the /apis root",
    call(apiGet, { account: "ops", path: "/apis/" }),
    ["GET /apis/"],
  ],
];

// asks.test.ts holds every path the functions that ask send; here, that each with an id is there.
test("the paths with an id in them are asserted for the functions that ask", () => {
  const inPath = changes
    .flatMap(({ expected }) => expected.paths)
    .map((path) => path.split("?")[0] ?? "")
    .filter((path) => /\/(?:d1|f\d|pg|s2)(?:\/|$)/u.test(path));
  assert.deepEqual([...new Set(inPath)].toSorted(), [
    "DELETE /api/alertmanager/grafana/api/v2/silence/s2",
    "GET /api/alertmanager/grafana/api/v2/silence/s2",
    "GET /api/dashboards/uid/d1",
    "GET /api/datasources/uid/pg",
    "GET /api/datasources/uid/pg/resources/api/v1/labels",
    "GET /api/folders/f1",
    "GET /api/folders/f2",
    "POST /api/folders/f1/move",
  ]);
});

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = answering(answer, gated);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
