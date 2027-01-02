// Where GitLab sends a request on: a read follows it by the rules of the first address, a write and
// what is read before one never do. And the paths that only lead to another address.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { api, apiGet, NotOffered } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import {
  fromSession,
  gate,
  gitlab,
  ok,
  oneByOne,
  SESSION,
} from "./fixtures.ts";

const FROM = "/api/v4/projects/old%2Fname/wikis";
const moved = (location: string, status = 302) => ({
  body: null,
  headers: { location },
  status,
});

test("a redirect within GitLab is held to the same rules as the first address", async () => {
  const { run, sent } = gitlab((request) =>
    request.path === FROM
      ? moved("https://gitlab.example.com/api/v4/projects/42/wikis?page=2", 301)
      : ok([{ slug: "home" }])
  );
  const followed = await run(call(apiGet, { path: FROM }));
  assert.ok(followed._tag === "Success");
  assert.deepEqual(followed.success.body, [{ slug: "home" }]);
  // The account that was redirected is asked again, named or not.
  assert.deepEqual(
    sent.map(({ account, method, path, query }) => ({
      account,
      method,
      path,
      query,
    })),
    [
      { account: undefined, method: "GET", path: FROM, query: undefined },
      {
        account: "work",
        method: "GET",
        path: "/api/v4/projects/42/wikis",
        query: { page: "2" },
      },
    ]
  );
  const refused = [
    "/api/v4/projects/42/secure_files/3/download",
    "/api/v4/projects/42/x/../terra%66orm/state/prod",
    "/api/v4/projects/42/releases/v1/downloads/x",
    "/api/v4/projects/42/variables.json",
    "/api/v4/projects/42/variables%2FKEY",
    "/api/v4/projects/42/hooks?token=x",
    "/api/v4/projects/42/issues?a=1&a=2",
    "/api/v4/user/support_pin",
    "/api/graphql",
    "/team/engine/-/raw/main/x",
    "https://gitlab.example.com//api/v4/user",
  ];
  await Promise.all(
    refused.map(async (to) => {
      const world = gitlab((request) =>
        request.path === FROM ? moved(to) : ok({ value: "x" })
      );
      const result = await world.run(call(apiGet, { path: FROM }));
      assert.ok(result._tag === "Failure", to);
      assert.ok(result.failure instanceof NotOffered, to);
      assert.equal(world.sent.length, 1, to);
    })
  );
  // One that goes round in a circle ends.
  const circle = gitlab(moved(FROM));
  const ended = await circle.run(call(apiGet, { path: FROM }));
  assert.ok(ended._tag === "Failure" && ended.failure instanceof NotOffered);
  assert.equal(circle.sent.length, 6);
});

test("a read that leads to another host fails, and says how to get a file", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const { run, sent } = gitlab(
      moved("https://files.example.com/a.txt?part=7", status)
    );
    // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
    const result = await run(call(apiGet, { path: FROM }));
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof ServiceRefused);
    assert.equal(result.failure.status, status);
    assert.equal(result.failure.redirected_to, "files.example.com");
    assert.match(result.failure.reason, /gitlab::file::download/u);
    assert.match(result.failure.reason, /a person opens in GitLab/u);
    assert.doesNotMatch(JSON.stringify(result.failure), /part=7/u);
    assert.deepEqual(
      sent.map(({ redirects }) => redirects),
      ["none"]
    );
  }
  // One that comes after a redirect within GitLab too; an answer without one is handed on as it is.
  const further = gitlab(({ path }) =>
    path === FROM
      ? moved("/api/v4/projects/42/wikis", 301)
      : moved("https://files.example.com/a.txt")
  );
  const refused = await further.run(call(apiGet, { path: FROM }));
  assert.ok(refused._tag === "Failure");
  assert.ok(refused.failure instanceof ServiceRefused);
  assert.equal(further.sent.length, 2);
  const missing = gitlab({ body: { message: "404 Not found" }, status: 404 });
  const said = await missing.run(call(apiGet, { path: FROM }));
  assert.ok(said._tag === "Success");
  assert.equal(said.success.status, 404);
});

const LATEST = "/api/v4/projects/42/releases/permalink/latest";
test("the latest release is read whatever its tag, though GitLab writes that otherwise than a caller may", async () => {
  // Ruby's url_encode, as GitLab makes the redirect, and encodeURIComponent.
  for (const [written, plain] of [
    ["v1%21%27%28%29%2A", "v1!'()*"],
    ["v1%2a", "v1*"],
    ["a%2Fb~1.0", "a%2Fb~1.0"],
    ["v1%2B%C3%BC", "v1%2B%C3%BC"],
  ] as const) {
    const { run, sent } = gitlab((request) =>
      request.path === LATEST
        ? moved(`/api/v4/projects/42/releases/${written}`)
        : ok({ tag_name: "it" })
    );
    // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
    const result = await run(call(apiGet, { path: LATEST }));
    assert.equal(result._tag, "Success", written);
    assert.equal(sent.at(-1)?.path, `/api/v4/projects/42/releases/${plain}`);
  }
  const { run, sent } = gitlab(ok({}));
  const typed = await run(
    call(apiGet, { path: "/api/v4/projects/42/releases/v1%21" })
  );
  assert.equal(typed._tag, "Failure");
  assert.equal(sent.length, 0);
});

const PAGE = "/api/v4/projects/team%2Fengine/wikis/home";
const deletion: typeof api.input.Type = { method: "DELETE", path: PAGE };

test("a write is never sent on, nor is what is read before one", async () => {
  await oneByOne(
    [301, 302, 303, 307, 308].flatMap((status) =>
      ["GET", "DELETE"].map((redirected) => ({ redirected, status }))
    ),
    async ({ redirected, status }) => {
      gate.allow(api, deletion, SESSION);
      const { run, sent } = gitlab((request) =>
        request.method === redirected
          ? moved("/api/v4/projects/42/wikis/home", status)
          : ok({ content: "# Home", slug: "home", title: "Home" })
      );
      const result = await run(call(api, deletion, fromSession));
      const which = `${redirected} ${status}`;
      assert.ok(result._tag === "Failure", which);
      assert.ok(result.failure instanceof ServiceRefused, which);
      assert.equal(result.failure.status, status);
      assert.match(result.failure.reason, /another address now/u);
      assert.ok(
        sent.every(({ path }) => path === PAGE),
        which
      );
      assert.equal(sent.at(-1)?.method, redirected);
    }
  );
});

test("a write that GitLab redirects to another host fails, and so does a read before one", async () => {
  await oneByOne(
    [301, 302, 303, 307, 308].flatMap((status) =>
      ["GET", "DELETE"].map((redirected) => ({ redirected, status }))
    ),
    async ({ redirected, status }) => {
      gate.allow(api, deletion, SESSION);
      const { run, sent } = gitlab((request) =>
        request.method === redirected
          ? moved("https://login.example.com/sign-in", status)
          : ok({ content: "# Home", slug: "home", title: "Home" })
      );
      const result = await run(call(api, deletion, fromSession));
      const which = `${redirected} ${status}`;
      assert.ok(result._tag === "Failure", which);
      assert.ok(result.failure instanceof ServiceRefused, which);
      assert.equal(result.failure.status, status);
      // Only of the write itself can nobody tell whether it was done.
      assert.equal(
        /Nobody can tell whether the change was made/u.test(
          result.failure.reason
        ),
        redirected === "DELETE",
        which
      );
      assert.equal(sent.at(-1)?.method, redirected);
      assert.ok(
        sent.every(({ redirects }) => redirects === "none"),
        which
      );
    }
  );
});

test("a connect that does not say where an answer is from gives nothing", async () => {
  // Without a description the stand-in says nothing of redirects, as an older connect does.
  const { run } = withConnect(
    functions.pipe(
      Layer.provide(settings.of(Schema.decodeUnknownSync(settings.schema)({})))
    ),
    ok({ value: "x" })
  );
  const result = await run(call(apiGet, { path: "/api/v4/version" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});

const PROJECT = "/api/v4/projects/42";

test("a path called like one that is refused is read, the refused ones are not", async () => {
  const { run, sent } = gitlab(ok({}));
  const read = [
    `${PROJECT}/releases`,
    `${PROJECT}/releases/v1/assets/links`,
    `${PROJECT}/releases/permalink/latest`,
    `${PROJECT}/repository/files/releases%2Fv1%2Fdownloads%2Fx/raw`,
    `${PROJECT}/repository/files/terraform%2Fstate.tf`,
    `${PROJECT}/repository/files/infra%2Fterraform%2Fstate%2Fmain.tf/raw`,
    `${PROJECT}/repository/files/secure_files%2Fdownload.sh`,
    `${PROJECT}/wikis/terraform%2Fstate.md`,
    `${PROJECT}/repository/branches/terraform%2Fstate.v2`,
    "/api/v4/projects/terraform%2Fstate.io/issues",
    `${PROJECT}/secure_files`,
  ];
  const answered = await run(
    Effect.all(read.map((path) => call(apiGet, { path })))
  );
  assert.equal(answered._tag, "Success", String(answered));
  assert.equal(sent.length, read.length);
  const refused = [
    `${PROJECT}/releases/v1/downloads/x`,
    "/api/v4/projects/team%2Fengine/releases/v1/downloads/bin/x",
    `${PROJECT}/releases/v1%2Fdownloads%2Fx`,
    `${PROJECT}/releases/v1/downloads.x/y`,
    `${PROJECT}/releases/permalink/latest/x`,
    `${PROJECT}/terraform%2Fstate%2Fprod`,
    `${PROJECT}/terraform/state.x/prod`,
    `${PROJECT}/terraform.x/state/prod`,
    "/api/v4/projects/team%2Fengine/terraform/state/prod/versions/3",
    `${PROJECT}/secure_files/5/download.json`,
    `${PROJECT}/secure_files.x/5/download.x%2Fy`,
    "/api/v4/projects%2F42%2Fterraform%2Fstate%2Fprod",
    "/api/v4/projects%2Fteam%2Fengine/secure_files/5/download",
  ];
  await Promise.all(
    refused.map(async (path) => {
      const result = await run(call(apiGet, { path }));
      assert.equal(result._tag, "Failure", path);
    })
  );
  assert.equal(sent.length, read.length);
});
