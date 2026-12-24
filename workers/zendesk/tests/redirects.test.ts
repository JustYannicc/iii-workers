// A path the caller chose, and where Zendesk redirects it.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiRead,
  apiWrite,
  createUpload,
  NotOffered,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { allowed, unasked, untyped } from "./gate.ts";
import { ok, zendesk } from "./harness.ts";
import { CREDENTIALS, NO_PATHS } from "./refused-paths.ts";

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
      ...CREDENTIALS,
      ...NO_PATHS,
      "/api/v2/groups.json?a=1&a=2",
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

test("a redirect to another host fails with that host, for a read and for a change", async () => {
  const elsewhere = moved("https://login.example.com/sign-in");
  const { run, sent } = zendesk({
    "GET /api/v2/organizations.json": elsewhere,
  });
  const read = await run(call(apiRead, { path: "/api/v2/organizations.json" }));
  assert.ok(read._tag === "Failure" && read.failure instanceof ServiceRefused);
  assert.equal(read.failure.redirected_to, "login.example.com");
  assert.deepEqual(
    sent.map(({ redirects }) => redirects),
    ["none"]
  );
  const uploaded = await allowed(
    createUpload,
    { base64: "eA==", content_type: "text/plain", file_name: "x.txt" },
    () => elsewhere
  );
  assert.equal(uploaded.failure, "ServiceRefused");
  assert.match(uploaded.said, /Nobody can tell whether the change was made/u);
  assert.match(uploaded.said, /login\.example\.com/u);
});

/** A change of an organization, with one of its three requests redirected: how many were sent. */
const changeRedirected = async (
  moves: (sent: Sent, nth: number) => boolean,
  status: number,
  to: string
) => {
  let asked = 0;
  const { failure, said } = await allowed(
    apiWrite,
    {
      fields: { notes: "New" },
      method: "PUT",
      now: { organization: "Support" },
      path: "/api/v2/organizations/12",
    },
    (sent) => {
      asked += 1;
      return moves(sent, asked)
        ? moved(to, status)
        : ok({ organization: { id: 12, name: "Support", notes: "Old" } });
    }
  );
  assert.equal(failure, "ServiceRefused");
  assert.ok(said.includes(`"status":${status}`), said);
  return asked;
};

test("neither a write nor a read it is held to is followed, not even to a path api::read reads", async () => {
  const redirects = [301, 302, 303, 307, 308].flatMap((status) =>
    [
      "/api/v2/organizations/13",
      "/api/v2/organizations/12.json",
      "/api/v2/groups.json",
      "/api/v2/oauth/tokens.json",
    ].map((to) => [status, to] as const)
  );
  const counts = await Promise.all(
    redirects.map(
      async ([status, to]) =>
        await Promise.all([
          // Its name, what it was before, and the change itself.
          changeRedirected((_, nth) => nth === 1, status, to),
          changeRedirected((_, nth) => nth === 2, status, to),
          changeRedirected(({ method }) => method === "PUT", status, to),
        ])
    )
  );
  assert.deepEqual(
    counts,
    redirects.map(() => [1, 2, 3])
  );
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

test("a path of a credential refuses whatever its ending, and one in no known form", async () => {
  const { run, sent } = zendesk({});
  await Promise.all(
    CREDENTIALS.map(async (path) => {
      const result = await run(call(apiRead, { path }));
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered,
        path
      );
    })
  );
  const others = await Promise.all(
    NO_PATHS.map(async (path) => await run(call(apiRead, { path })))
  );
  assert.deepEqual(
    others.map(({ _tag }) => _tag),
    NO_PATHS.map(() => "Failure")
  );
  assert.deepEqual(sent, []);
});

test("no write takes a body or a query, whose fields could hold a credential, nor a credential's path", async () => {
  const change = {
    fields: { notes: "New" },
    method: "PUT",
    now: { organization: "Support" },
    path: "/api/v2/organizations/12",
  };
  const calls = [
    { ...change, body: { password: "x" } },
    { ...change, query: { "user[password]": "x" } },
    { ...change, fields: { password: "x" } },
    { ...change, fields: { token: "x" } },
    ...[...CREDENTIALS, ...NO_PATHS, "/api/v2/users/1/password.json"].map(
      (path) => ({ ...change, path })
    ),
  ];
  const all = await Promise.all(
    calls.map(
      async (input) =>
        await unasked(untyped(apiWrite), input, () => ok({ done: true }))
    )
  );
  for (const { paths, said } of all) {
    assert.doesNotMatch(said, /^$|not_through_harness/u);
    assert.deepEqual(paths, []);
  }
});

test("what only shares a name with a credential goes out, and a session's own token stays here", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/custom_objects/token/records": ok({ records: [] }),
    "GET /api/v2/users/me/session.json": ok({
      session: { authenticity_token: "made-up-secret", id: 1 },
    }),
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
  assert.equal(sent.length, 2);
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
