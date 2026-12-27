// Where Grafana redirects a path the caller gave: grafana::api::get goes only where the caller could
// have gone, and what a person approved goes nowhere else.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import type { Sent } from "connect/testing";
import { Option, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiGetThrough,
  apiSend,
  expireSilence,
  runQuery,
  ServiceRefused,
} from "../src/contracts.ts";
import { allowed } from "./gate.ts";
import { grafana, ok } from "./harness.ts";
import {
  CREDENTIALS,
  HANDED_ON,
  MINTS,
  NO_PATHS,
  POINTS,
} from "./refused-paths.ts";

const moved = (location: string, status = 302) => ({
  body: null,
  headers: { location },
  status,
});
const REDIRECTS = [301, 302, 303, 307, 308];

test("a redirect within Grafana is held to the same rules as the first address", async () => {
  const followed = grafana({
    "GET /api/folders": moved("/api/teams/search?limit=5"),
    "GET /api/teams/search": ok({ id: 1 }),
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
      ...CREDENTIALS.map(
        ({ path, query = {} }) =>
          `${path}?${new URLSearchParams(query).toString()}`
      ),
      ...POINTS,
      ...HANDED_ON,
      ...NO_PATHS,
      "/api/teams/search?a=1&a=2",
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

test("an answer after a redirect is blanked as that of the path it came from", async () => {
  const { run } = grafana({
    "GET /api/datasources": ok([{ name: "Shop", password: "made-up" }]),
    "GET /api/folders": moved("/api/datasources"),
  });
  const read = await run(call(apiGet, { path: "/api/folders" }));
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success.body, [{ name: "Shop", password: "[blank]" }]);
});

/** Has the nth request redirected, and says how many were sent and how. */
const redirecting = (
  nth: number,
  status: number,
  to: string,
  body: Readonly<Record<string, string>>
) => {
  const all: Sent[] = [];
  return {
    asked: () => all.length,
    has: (sent: Sent) => {
      all.push(sent);
      return all.length === nth ? moved(to, status) : ok(body);
    },
    /** Whether connect hands back a redirect of each request instead of following it. */
    stays: () => all.every(({ redirects }) => redirects === "none"),
  };
};

const cases = REDIRECTS.flatMap((status) =>
  [
    "/api/teams/search",
    "/api/folders/f2",
    "/api/datasources/uid/pg/health",
    "/api/datasources/uid/pg/health/",
    "/api/org/invites",
  ].map((to) => [status, to] as const)
);

test("neither a GET the person approved nor its data source's name is followed, not even within that data source", async () => {
  await Promise.all(
    [1, 2].flatMap((nth) =>
      cases.map(async ([status, to]) => {
        const { asked, has, stays } = redirecting(nth, status, to, {
          name: "Platform",
          uid: "pg",
        });
        const ran = await allowed(
          apiGetThrough,
          {
            datasourceName: "Platform",
            path: "/api/datasources/uid/pg/health",
          },
          has
        );
        assert.deepEqual([ran.failure, asked()], ["ServiceRefused", nth], to);
        assert.ok(ran.said.includes(`"status":${status}`), ran.said);
        assert.ok(stays());
      })
    )
  );
});

test("after an approved query that failed the kind of its data source is read without following a redirect", async () => {
  let reads = 0;
  const ran = await allowed(
    runQuery,
    {
      datasource: "pg",
      datasourceName: "Platform",
      model: { rawSql: "select 1" },
    },
    (sent) => {
      if (sent.method === "POST") {
        const failed = { error: "request with VVV failed", frames: [] };
        return { body: { results: { A: failed } }, status: 400 };
      }
      reads += 1;
      return reads === 1
        ? ok({ name: "Platform", type: "prometheus", uid: "pg" })
        : moved("/api/datasources/uid/other");
    }
  );
  assert.equal(reads, 2);
  assert.ok(ran.stays);
  assert.equal(ran.failure, undefined, ran.said);
  assert.doesNotMatch(JSON.stringify(ran.answer), /VVV/u);
});

const ELSEWHERE = "https://login.example.com/sign-in";

test("a redirect to another host is an answer to no function: it fails with that host", async () => {
  const { run, sent } = grafana({ "GET /api/folders": moved(ELSEWHERE) });
  const read = await run(call(apiGet, { path: "/api/folders" }));
  assert.ok(read._tag === "Failure" && read.failure instanceof ServiceRefused);
  assert.equal(read.failure.redirected_to, "login.example.com");
  assert.deepEqual(
    sent.map(({ redirects }) => redirects),
    ["none"]
  );
  const disk = { name: "alertname", value: "DiskFull" };
  const silence = { comment_now: "Deploy", id: "s1", matchers_now: [disk] };
  const there = {
    comment: "Deploy",
    endsAt: "2026-12-24T12:00:00Z",
    id: "s1",
    matchers: [{ ...disk, isEqual: true, isRegex: false }],
  };
  const query = {
    datasource: "pg",
    datasourceName: "Platform",
    model: { rawSql: "delete from jobs" },
  };
  // The change itself is redirected, after the reads it is held to.
  const changed = [
    await allowed(expireSilence, silence, ({ method }) =>
      method === "GET" ? ok(there) : moved(ELSEWHERE)
    ),
    await allowed(runQuery, query, ({ method }) =>
      method === "GET" ? ok({ name: "Platform", uid: "pg" }) : moved(ELSEWHERE)
    ),
  ];
  for (const { changes, failure, said } of changed) {
    assert.equal(failure, "ServiceRefused", said);
    assert.equal(changes.length, 1);
    assert.match(said, /Nobody can tell whether the change was made/u);
  }
});

test("a query a person approved may have run when Grafana had trouble", async () => {
  const query = {
    datasource: "pg",
    datasourceName: "Platform",
    model: { rawSql: "delete from jobs" },
  };
  const { failure, said } = await allowed(runQuery, query, ({ method }) =>
    method === "GET"
      ? ok({ name: "Platform", uid: "pg" })
      : { body: null, status: 504 }
  );
  assert.equal(failure, "ServiceRefused", said);
  assert.match(said, /Nobody can tell whether the change was made/u);
});

test("neither a write nor a read it is held to is followed, not even to a path grafana::api::get reads", async () => {
  await Promise.all(
    // The folder, by the name it has, and the change itself.
    [1, 2].flatMap((nth) =>
      cases.map(async ([status, to]) => {
        const { asked, has, stays } = redirecting(nth, status, to, {
          title: "Platform",
          uid: "f1",
        });
        const ran = await allowed(
          apiSend,
          {
            fields: { title: "Runbooks" },
            method: "PUT",
            now: { folder: "Platform" },
            path: "/api/folders/f1",
          },
          has
        );
        assert.deepEqual([ran.failure, asked()], ["ServiceRefused", nth], to);
        assert.equal(ran.changes.length, nth === 2 ? 1 : 0);
        assert.ok(stays());
      })
    )
  );
});

/** What grafana::api::send takes, before anybody is asked: it never gets to send another call. */
const isTaken = (path: string, method: string) =>
  Option.isSome(
    Schema.decodeUnknownOption(apiSend.input)({
      fields: {},
      method,
      now: { dashboard: "Platform" },
      path,
    })
  );

test("no write goes to a path that answers with a credential, nor to any other refused one", () => {
  assert.ok(isTaken("/api/dashboards/uid/d1", "DELETE"));
  const paths = [
    ...MINTS,
    ...CREDENTIALS.map(({ path }) => path),
    ...POINTS,
    ...HANDED_ON,
    ...NO_PATHS,
  ];
  assert.deepEqual(
    paths.filter((path) =>
      ["POST", "PUT", "PATCH", "DELETE"].some((method) => isTaken(path, method))
    ),
    []
  );
});

test("a connect that does not say where an answer is from gives nothing", async () => {
  // Without a description the stand-in says nothing of redirects, as an older connect does.
  const { run } = grafana({ "GET /api/folders": ok({ id: 1 }) }, {}, {});
  const result = await run(call(apiGet, { path: "/api/folders" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});
