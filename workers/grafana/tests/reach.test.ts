// Any endpoint, a dashboard drawn as a picture, and the capabilities that wait for another route.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiSend,
  askAssistant,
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
import { grafana, ok } from "./harness.ts";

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
      redirects: "away",
      service: "grafana",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.body, [
    { title: "Platform", uid: "platform" },
  ]);
});

const moved = (location: string, status = 302) => ({
  body: null,
  headers: { location },
  status,
});

test("a redirect within Grafana is held to the same rules as the first address", async () => {
  const followed = grafana({
    "GET /api/folders": moved("/api/teams?limit=5"),
    "GET /api/teams": ok({ id: 1 }),
  });
  const read = await followed.run(call(apiGet, { path: "/api/folders" }));
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success.body, { id: 1 });
  assert.deepEqual(followed.sent[1]?.query, { limit: "5" });
  // The account that was redirected is asked again, named or not.
  assert.deepEqual(
    followed.sent.map(({ account }) => account),
    [undefined, "work"]
  );
  await Promise.all(
    [
      "/api/org/invites",
      "/api/org/%69nvites/",
      "/api/snapshots-delete/k",
      "/api/teams?decrypt=true",
      "/api/teams?a=1&a=2",
      "/login",
      "https://your-stack.grafana.net/d/x",
    ].map(async (to) => {
      const { run, sent } = grafana({ "GET /api/folders": moved(to) });
      const refused = await run(call(apiGet, { path: "/api/folders" }));
      assert.ok(refused._tag === "Failure", to);
      assert.ok(refused.failure instanceof ServiceRefused, to);
      assert.equal(refused.failure.status, 302, to);
      assert.equal(sent.length, 1, to);
    })
  );
  // One that goes round in a circle ends.
  const circle = grafana({ "GET /api/folders": moved("/api/folders") });
  const ended = await circle.run(call(apiGet, { path: "/api/folders" }));
  assert.equal(ended._tag, "Failure");
  assert.equal(circle.sent.length, 6);
});

/** What a POST that is redirected sends, one request after the other. */
const postRedirected = async (status: number, to: string) => {
  const { run, sent } = grafana({ "POST /api/folders": moved(to, status) });
  await run(
    call(apiSend, {
      body: { name: "x" },
      method: "POST",
      path: "/api/folders",
    })
  );
  return sent.map(({ body, method, path }) => ({ body, method, path }));
};

test("no write is repeated at an address Grafana redirects it to", async () => {
  const first = { body: { name: "x" }, method: "POST", path: "/api/folders" };
  assert.deepEqual(await postRedirected(307, "/api/teams"), [first]);
  assert.deepEqual(await postRedirected(308, "/api/teams"), [first]);
  // The others lead to a read of what the write made.
  assert.deepEqual(await postRedirected(303, "/api/teams"), [
    first,
    { body: undefined, method: "GET", path: "/api/teams" },
  ]);
});

test("a connect that does not say where an answer is from gives nothing", async () => {
  // Without a description the stand-in says nothing of redirects, as an older connect does.
  const { run } = grafana({ "GET /api/folders": ok({ id: 1 }) }, {}, {});
  const result = await run(call(apiGet, { path: "/api/folders" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});

test("a path outside the API, or one that climbs out of it, is refused before anything is sent", async () => {
  const { run, sent } = grafana({});
  const paths = [
    "/login",
    "/api/../admin",
    "/api/folders?limit=1",
    "api/folders",
    "/apis/./x",
    "/api/%2e%2E/admin",
  ];
  const results = await Promise.all(
    paths.map(async (path) => await run(call(apiGet, { path })))
  );
  assert.deepEqual(
    results.map((result) => result._tag),
    paths.map(() => "Failure")
  );
  assert.deepEqual(sent, []);
  const fine = await run(
    call(apiGet, {
      path: "/apis/dashboard.grafana.app/v1/namespaces/default/dashboards",
    })
  );
  assert.ok(fine._tag === "Failure" && fine.failure instanceof ServiceRefused);
});

test("a write sends its method and JSON body to the path", async () => {
  const { run, sent } = grafana({
    "POST /api/folders": ok({ title: "Runbooks", uid: "runbooks" }),
  });
  const result = await run(
    call(apiSend, {
      body: { title: "Runbooks" },
      method: "POST",
      path: "/api/folders",
    })
  );
  assert.equal(sent[0]?.method, "POST");
  assert.deepEqual(sent[0]?.body, { title: "Runbooks" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.body, { title: "Runbooks", uid: "runbooks" });
});

test("a request that would hand over a credential, or delete through a link, is refused before anything is sent", async () => {
  const { run, sent } = grafana({});
  const writes = [
    "/api/serviceaccounts/7/tokens",
    "/api/serviceaccounts/7/tokens/",
    "/api/serviceaccounts/7/TOKENS",
    "/api/auth/keys",
    "/api/auth/%6beys",
    "/api/cloudmigration/token",
    "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/tokens",
    "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/tokens/x",
    "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/tokens%2Fx",
    "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa%0A/tokens/x",
    "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/%74okens/%ff",
    "/api/org/invites",
  ];
  const reads: { path: string; query?: Record<string, string> }[] = [
    { path: "/api/org/invites" },
    { path: "/api/snapshots-delete/abc" },
    {
      path: "/apis/dashboard.grafana.app/v0alpha1/namespaces/default/snapshots/k/deletekey",
    },
    { path: "/api/x/..%2Forg/invites" },
    { path: "/api//org/invites" },
    {
      path: "/api/v1/provisioning/contact-points/export",
      query: { Decrypt: "true" },
    },
  ];
  const results = await Promise.all([
    ...writes.map(
      async (path) => await run(call(apiSend, { method: "POST", path }))
    ),
    ...reads.map(async (input) => await run(call(apiGet, input))),
  ]);
  assert.deepEqual(
    results.map((result) => result._tag),
    [...writes, ...reads].map(() => "Failure")
  );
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
