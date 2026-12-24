// A path the caller chose, and where Zendesk redirects it.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { call } from "iii-effect";
import { test } from "vitest";

import { apiRead, apiWrite, NotOffered } from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { ok, zendesk } from "./harness.ts";

const moved = (location: string, status = 302) => ({
  body: null,
  headers: { location },
  status,
});

test("a redirect within Zendesk is held to the same rules as the first address", async () => {
  const followed = zendesk({
    "GET /api/v2/organizations.json": moved("/api/v2/groups.json?limit=5"),
    "GET /api/v2/groups.json": ok({ id: 1 }),
  });
  const read = await followed.run(
    call(apiRead, { path: "/api/v2/organizations.json" })
  );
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
      "/api/v2/api_tokens.json",
      "/api/v2/oauth/tokens.json",
      "/api/v2/webhooks/1/signing_secret",
      "/api/v2/%6Fauth/clients.json",
      "/api/v2/groups.json?a=1&a=2",
      "/hc/en-us",
      "https://acme.zendesk.com/access/x",
    ].map(async (to) => {
      const { run, sent } = zendesk({
        "GET /api/v2/organizations.json": moved(to),
      });
      const refused = await run(
        call(apiRead, { path: "/api/v2/organizations.json" })
      );
      assert.ok(refused._tag === "Failure", to);
      assert.ok(refused.failure instanceof ServiceRefused, to);
      assert.equal(refused.failure.status, 302, to);
      assert.equal(sent.length, 1, to);
    })
  );
  // One that goes round in a circle ends.
  const circle = zendesk({
    "GET /api/v2/organizations.json": moved("/api/v2/organizations.json"),
  });
  const ended = await circle.run(
    call(apiRead, { path: "/api/v2/organizations.json" })
  );
  assert.equal(ended._tag, "Failure");
  assert.equal(circle.sent.length, 6);
});

/** What a POST that is redirected sends, one request after the other. */
const postRedirected = async (status: number, to: string) => {
  const { run, sent } = zendesk({
    "POST /api/v2/organizations.json": moved(to, status),
  });
  await run(
    call(apiWrite, {
      body: { name: "x" },
      method: "POST",
      path: "/api/v2/organizations.json",
    })
  );
  return sent.map(({ body, method, path }) => ({ body, method, path }));
};

test("no write is repeated at an address Zendesk redirects it to", async () => {
  const first = {
    body: { name: "x" },
    method: "POST",
    path: "/api/v2/organizations.json",
  };
  assert.deepEqual(await postRedirected(307, "/api/v2/groups.json"), [first]);
  assert.deepEqual(await postRedirected(308, "/api/v2/groups.json"), [first]);
  // The others lead to a read of what the write made.
  assert.deepEqual(await postRedirected(303, "/api/v2/groups.json"), [
    first,
    { body: undefined, method: "GET", path: "/api/v2/groups.json" },
  ]);
});

test("a connect that does not say where an answer is from gives nothing", async () => {
  // Without a description the stand-in says nothing of redirects, as an older connect does.
  const { run } = zendesk(
    { "GET /api/v2/organizations.json": ok({ id: 1 }) },
    {},
    {}
  );
  const result = await run(
    call(apiRead, { path: "/api/v2/organizations.json" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});

test("a path of a credential refuses whatever its ending, and a write that names one in its query", async () => {
  const { run, sent } = zendesk({});
  const reads = [
    "/api/v2/api_tokens.xml",
    "/api/v2/api_tokens.json.json",
    "/api/v2/webhooks/1/signing_secret.xml",
    "/api/v2/help_center/integration/token",
    "/api/v2/help_center/integration/token.json",
    "/api/v2/Help_Center/integration/token.x",
    "/api/v2/help_center/en-us/integration/token",
    "/api/v2/help_center.json/integration/token",
    "/api/v2/help_center/integration.json/token",
  ].map((path) => call(apiRead, { path }));
  const writes = [
    "password",
    "user[password]",
    "user[Password]",
    "user[password][]",
    "user[password]]",
    "webhook[authentication][data][value]",
    "token",
  ].map((name) =>
    call(apiWrite, {
      method: "PUT",
      path: "/api/v2/users/1.json",
      query: { [name]: "x" },
    })
  );
  // An upload's own token goes to an upload alone.
  const elsewhere = [
    "/api/v2/targets/uploads.json",
    "/api/v2/targets/1/uploads",
    "/api/v2/custom_objects/uploads/records",
  ].map((path) =>
    call(apiWrite, { method: "POST", path, query: { token: "x" } })
  );
  await Promise.all(
    [...reads, ...writes, ...elsewhere].map(async (asks) => {
      const result = await run(asks);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered
      );
    })
  );
  assert.deepEqual(sent, []);
});

test("what only shares a name with a credential goes out, and a session's own token stays here", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/custom_objects/token/records": ok({ records: [] }),
    "GET /api/v2/users/me/session.json": ok({
      session: { authenticity_token: "made-up-secret", id: 1 },
    }),
    "POST /api/v2/uploads.json": ok({ upload: {} }),
  });
  const records = await run(
    call(apiRead, { path: "/api/v2/custom_objects/token/records" })
  );
  assert.equal(records._tag, "Success");
  const session = await run(
    call(apiRead, { path: "/api/v2/users/me/session.json" })
  );
  assert.ok(session._tag === "Success");
  assert.doesNotMatch(JSON.stringify(session.success.body), /made-up-secret/u);
  const upload = await run(
    call(apiWrite, {
      method: "POST",
      path: "/api/v2/uploads.json",
      query: { filename: "a.txt", token: "u1" },
    })
  );
  assert.equal(upload._tag, "Success");
  assert.equal(sent.length, 3);
});

test("the worker's event says how many redirects were followed, and not where to", async () => {
  const events: unknown[] = [];
  const { run } = zendesk(
    {
      "GET /api/v2/groups.json": ok({ groups: [] }),
      "GET /api/v2/organizations.json": moved("/api/v2/groups.json?name=Ada"),
    },
    {},
    {
      account: { site: "acme" },
      onEvent: (event) => {
        events.push(event);
      },
      service: service.service,
    }
  );
  await run(call(apiRead, { path: "/api/v2/organizations.json" }));
  const said = JSON.stringify(events);
  assert.match(said, /"redirects":1/u);
  assert.doesNotMatch(said, /Ada/u);
});
