// Any endpoint, a dashboard drawn as a picture, and the capabilities that wait for another route.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiGetThrough,
  askAssistant,
  describeApiGetThrough,
  installPlugin,
  listChecks,
  listLoadTests,
  listServerUsers,
  listStacks,
  NeedsAnotherRoute,
  renderDashboard,
  ServiceRefused,
  whoIsOnCall,
} from "../src/contracts.ts";
import { grafana as description } from "../src/service.ts";
import { linesOf } from "./gate.ts";
import { grafana, ok } from "./harness.ts";
import { CREDENTIALS, NO_PATHS } from "./refused-paths.ts";

test("any API path is read with GET, and its answer passed on as Grafana sent it", async () => {
  const { run, sent } = grafana({
    "GET /api/folders": ok([{ title: "Platform", uid: "platform" }]),
  });
  const result = await run(
    call(apiGet, {
      account: "ops",
      path: "/api/folders",
      query: { limit: "5" },
    })
  );
  assert.deepEqual(sent, [
    {
      account: "ops",
      method: "GET",
      path: "/api/folders",
      query: { limit: "5" },
      redirects: "none",
      service: "grafana",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.body, [
    { title: "Platform", uid: "platform" },
  ]);
});

test("a path outside the API, or one that climbs out of it, is refused before anything is sent", async () => {
  const { run, sent } = grafana({});
  const paths = [...NO_PATHS, "/api/folders?limit=1", "api/folders"];
  const results = await Promise.all(
    [apiGet, apiGetThrough].flatMap((contract) =>
      paths.map(async (path) => await run(call(contract, { path })))
    )
  );
  assert.deepEqual(
    results.map((result) => result._tag),
    [...paths, ...paths].map(() => "Failure")
  );
  assert.deepEqual(sent, []);
  const fine = await run(
    call(apiGet, {
      path: "/apis/dashboard.grafana.app/v1/namespaces/default/dashboards",
    })
  );
  assert.ok(fine._tag === "Failure" && fine.failure instanceof ServiceRefused);
});

test("a request that would hand over a credential, or delete through a link, is refused before anything is sent", async () => {
  const { run, sent } = grafana({});
  const results = await Promise.all(
    CREDENTIALS.map(async (input) => await run(call(apiGet, input)))
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Failure");
    assert.match(
      JSON.stringify(result.failure),
      /hand a credential to the caller/u,
      CREDENTIALS[at]?.path
    );
  }
  for (const line of await linesOf(describeApiGetThrough, CREDENTIALS)) {
    assert.match(line, /^This will be refused: this would hand a credential/u);
  }
  assert.deepEqual(sent, []);
});

test("a panel is drawn by Grafana's renderer and handed over as a PNG", async () => {
  const { run, sent } = grafana({
    "GET /api/frontend/settings": ok({ rendererAvailable: true }),
    "GET /render/d-solo/api/_": { body: "iVBORw0KGgo=", status: 200 },
  });
  const result = await run(
    call(renderDashboard, { from: "now-1h", panel: 3, uid: "api", width: 800 })
  );
  assert.deepEqual(sent[1]?.query, {
    from: "now-1h",
    panelId: "3",
    timeout: "25",
    width: "800",
  });
  assert.equal(sent[1]?.answer, "base64");
  assert.equal(sent[1]?.accept, "image/png");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.base64, "iVBORw0KGgo=");
});

test("a whole dashboard is asked for at its full height", async () => {
  const { run, sent } = grafana({
    "GET /api/frontend/settings": ok({ rendererAvailable: true }),
    "GET /render/d/api/_": { body: "iVBORw0KGgo=", status: 200 },
  });
  const result = await run(
    call(renderDashboard, { height: 300, uid: "api", whole: true })
  );
  assert.equal(sent[1]?.path, "/render/d/api/_");
  assert.deepEqual(sent[1]?.query, { height: "-1", timeout: "25" });
  assert.equal(result._tag, "Success");
});

test("a Grafana that does not say whether it has a renderer is taken to have none", async () => {
  const { run, sent } = grafana({ "GET /api/frontend/settings": ok({}) });
  const result = await run(call(renderDashboard, { uid: "api" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  assert.equal(sent.length, 1);
});

test("without the renderer, drawing fails with the route that will do it, and nothing is drawn", async () => {
  const { run, sent } = grafana({
    "GET /api/frontend/settings": ok({ rendererAvailable: false }),
  });
  const result = await run(call(renderDashboard, { uid: "api" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  assert.match(result.failure.route, /browser worker/u);
  assert.equal(sent.length, 1);
});

test("each capability the API lacks fails with NeedsAnotherRoute, naming its route, and sends nothing", async () => {
  const { run, sent } = grafana({});
  const routes = [
    await run(call(listStacks, {})),
    await run(call(whoIsOnCall, {})),
    await run(call(askAssistant, { question: "why is p99 up?" })),
    await run(call(listServerUsers, {})),
    await run(call(listChecks, {})),
    await run(call(listLoadTests, {})),
    await run(call(installPlugin, { plugin: "grafana-piechart-panel" })),
  ].map((result) => {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
    );
    return result.failure.route;
  });
  assert.match(routes[0] ?? "", /grafana\.com/u);
  assert.match(routes[1] ?? "", /OnCall/u);
  assert.match(routes[2] ?? "", /browser worker/u);
  assert.match(routes[3] ?? "", /basic auth/u);
  assert.match(routes[4] ?? "", /Synthetic Monitoring/u);
  assert.match(routes[5] ?? "", /k6/u);
  assert.match(routes[6] ?? "", /server admin/u);
  assert.deepEqual(sent, []);
});

test("the address field names the Grafana instance in plain language", () => {
  assert.equal(description.service.site?.name, "Your Grafana address");
});
