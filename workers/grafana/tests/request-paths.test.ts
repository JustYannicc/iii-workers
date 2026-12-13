// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of every request, follow-ups included, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiSend,
  expireSilence,
  getAlertRule,
  getDashboard,
  renderDashboard,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { defaults } from "./harness.ts";

const served = serve(...functions).pipe(Layer.provide(settings.of(defaults)));

// Grafana's answer: it has its image renderer, draws a PNG, and answers anything else with {}.
const answer = (sent: Sent): Answer => {
  if (sent.path === "/api/frontend/settings") {
    return { body: { rendererAvailable: true }, status: 200 };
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
    "expiring a silence",
    call(expireSilence, {
      account: "ops",
      id: "8a2c4f1e-0b6d-4e3a-9f7c-1d2e3f4a5b6c",
    }),
    [
      "DELETE /api/alertmanager/grafana/api/v2/silence/8a2c4f1e-0b6d-4e3a-9f7c-1d2e3f4a5b6c",
    ],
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
    "reading through a data source's proxy, many segments deep",
    call(apiGet, {
      account: "ops",
      path: "/api/datasources/proxy/uid/prom/api/v1/label/__name__/values",
      query: { "match[]": 'up{job="api"}' },
    }),
    [
      "GET /api/datasources/proxy/uid/prom/api/v1/label/__name__/values?match%5B%5D=up%7Bjob%3D%22api%22%7D",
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
    call(apiGet, {
      account: "ops",
      path: "/api/datasources/proxy/uid/json/",
    }),
    ["GET /api/datasources/proxy/uid/json/"],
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
  [
    "writing to any API path",
    call(apiSend, {
      account: "ops",
      body: { title: "Q3 plan/draft" },
      method: "POST",
      path: "/api/folders",
    }),
    ["POST /api/folders"],
  ],
  [
    "deleting under /apis",
    call(apiSend, {
      account: "ops",
      method: "DELETE",
      path: "/apis/folder.grafana.app/v1beta1/namespaces/default/folders/f1",
      query: { dryRun: "All" },
    }),
    [
      "DELETE /apis/folder.grafana.app/v1beta1/namespaces/default/folders/f1?dryRun=All",
    ],
  ],
  [
    "writing to a path that ends in a slash",
    call(apiSend, {
      account: "ops",
      body: {},
      method: "PUT",
      path: "/api/datasources/proxy/uid/json/items/",
    }),
    ["PUT /api/datasources/proxy/uid/json/items/"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(served, answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
