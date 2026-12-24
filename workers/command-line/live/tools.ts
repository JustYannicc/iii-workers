// The vendors' real tools in the real container, with connect and the services standing in: run it
// after changing a version in container/Containerfile. It needs Podman and the image, and no
// account, engine or network.
//
//   podman build -t localhost/command-line:1 workers/command-line/container
//   node workers/command-line/live/tools.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { getAccount, request } from "connect/contracts";
import { asSent, wentTo } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";

import { boxesLive } from "../src/box.ts";
import { read } from "../src/contracts.ts";
import type { ToolName } from "../src/contracts.ts";
import { readLive } from "../src/functions.ts";
import { hostLive } from "../src/host.ts";
import { slotsLive } from "../src/running.ts";
import { settings } from "../src/settings.ts";

const TOKEN = "never-shown-0000";
/** What each service answers, by the start of the path; every answer also carries a made-up token. */
const ANSWERS = {
  "/-/whoami": { username: "sample-person" },
  "/api/v4/projects": {},
  "/api/v4/user": { id: 1, username: "sample-person" },
  "/js-tokens": {
    "dist-tags": { latest: "1.0.0" },
    name: "js-tokens",
    versions: { "1.0.0": { name: "js-tokens", version: "1.0.0" } },
  },
  "/teams/": { id: "team_1", name: "Sample", slug: "sample-team" },
  "/v1/organizations": {
    data: [
      {
        created_at: "2026-01-01T00:00:00Z",
        id: "o1",
        name: "sample-org",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
  },
  "/v2/user": {
    user: {
      defaultTeamId: "team_1",
      email: "sample@example.com",
      id: "abc",
      uid: "abc",
      username: "sample-person",
      version: "northstar",
    },
  },
  "/v9/projects": {
    pagination: { count: 1, next: null },
    projects: [
      {
        id: "prj_1",
        latestDeployments: [],
        name: "sample-project",
        targets: {},
        updatedAt: 1,
      },
    ],
  },
};

const sent: string[] = [];
const connect = serve(
  implement(getAccount, ({ service }) =>
    Effect.succeed({
      account: "work",
      account_id: "00000000-0000-4000-8000-000000000001",
      connected_at: "2026-01-01T00:00:00.000Z",
      default: true,
      display_name: "work",
      identity: { id: "1", name: "sample-person" },
      labels: [],
      named: true,
      scopes: [],
      service,
      services: [service],
      sign_in_url: "http://127.0.0.1:3111/connect/start",
      status: "connected" as const,
    })
  ),
  implement(request, (input) => {
    const one = asSent(input);
    sent.push(wentTo(one));
    const found = Object.entries(ANSWERS).find(([start]) =>
      one.path.startsWith(start)
    );
    // A package's page is public and passed on as it is.
    const page = found?.[0] === "/js-tokens" ? {} : { access_token: TOKEN };
    const body = JSON.stringify({ ...found?.[1], ...page });
    return Effect.succeed({
      account: "work",
      body: Buffer.from(body).toString("base64"),
      content_type: "application/json",
      headers: {},
      redirect: null,
      status: found === undefined ? 404 : 200,
    });
  })
);

const worker = serve(readLive).pipe(
  Layer.provide(slotsLive),
  Layer.provide(boxesLive),
  Layer.provide(hostLive),
  Layer.provide(
    settings.of({
      check_hours: 6,
      longest_run_seconds: 60,
      output_kilobytes: 64,
    })
  ),
  Layer.provideMerge(connect),
  Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
);

const cases: readonly {
  readonly args: readonly string[];
  readonly prints?: RegExp;
  readonly stops?: string;
  readonly tool: ToolName;
}[] = [
  { args: ["api", "user"], prints: /sample-person/u, tool: "glab" },
  {
    args: ["api", "-X", "POST", "projects/1/star"],
    stops: "would_change",
    tool: "glab",
  },
  {
    args: ["variable", "list", "-R", "group/project"],
    stops: "not_open",
    tool: "glab",
  },
  { args: ["whoami"], prints: /sample-person/u, tool: "npm" },
  {
    args: ["view", "js-tokens", "name"],
    prints: /js-tokens/u,
    tool: "npm",
  },
  { args: ["whoami"], prints: /sample-person/u, tool: "vercel" },
  { args: ["project", "ls"], prints: /sample-project/u, tool: "vercel" },
  {
    args: ["org", "list", "--format", "json"],
    prints: /sample-org/u,
    tool: "pscale",
  },
];

const results = await Effect.runPromise(
  Effect.forEach(
    cases,
    ({ args, tool }) => call(read, { args, tool }).pipe(Effect.result),
    { concurrency: 2 }
  ).pipe(Effect.provide(worker))
);

for (const [at, { args, prints, stops, tool }] of cases.entries()) {
  const result = results[at];
  const name = [tool, ...args].join(" ");
  assert.ok(result?._tag === "Success", `${name}: ${JSON.stringify(result)}`);
  const { exit_code, stderr, stdout, stopped } = result.success;
  const said = `${name}: ${exit_code} ${stdout} ${stderr}`;
  assert.ok(!said.includes(TOKEN), `${name} printed a credential`);
  if (prints !== undefined) {
    assert.equal(exit_code, 0, said);
    assert.match(stdout, prints, said);
  }
  assert.deepEqual(
    [...new Set(stopped.map(({ why }) => why))],
    stops === undefined ? [] : [stops],
    said
  );
  console.log(`ok  ${name}`);
}
const left = execFileSync(
  process.env.COMMAND_LINE_CONTAINER_COMMAND ?? "podman",
  ["ps", "--all", "--quiet", "--filter", "name=command-line-"],
  { encoding: "utf-8" }
);
assert.equal(left.trim(), "", "a container was left behind");
console.log(
  `${sent.length} requests went through connect:\n${sent.join("\n")}`
);
