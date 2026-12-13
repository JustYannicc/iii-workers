// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A project name or a deployment's
// address is one segment, its dots kept.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  deploymentEvents,
  getDeployment,
  getProject,
  listEnv,
} from "../src/contracts.ts";
import {
  deploymentEventsLive,
  getDeploymentLive,
  getProjectLive,
  listEnvLive,
} from "../src/functions.ts";

const functions = serve(
  getProjectLive,
  getDeploymentLive,
  deploymentEventsLive,
  listEnvLive
);

// Names and addresses are letters, digits, dots, dashes and underscores (the contract's PathName).
const PROJECT = "my_app-2.web";
const ADDRESS = "my-app-abc123.vercel.app";

/** What a case is, the call it makes, and the requests that call sends, in order. */
type Case = readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a project",
    call(getProject, { account: "work", project: PROJECT }),
    ["GET /v9/projects/my_app-2.web"],
  ],
  [
    "getting a team's project by its id",
    call(getProject, { account: "work", project: "prj_1a", team: "team_x9" }),
    ["GET /v9/projects/prj_1a?teamId=team_x9"],
  ],
  [
    "getting a deployment by its address",
    call(getDeployment, { account: "work", deployment: ADDRESS, team: "acme" }),
    ["GET /v13/deployments/my-app-abc123.vercel.app?slug=acme"],
  ],
  [
    "reading a deployment's build log from the end",
    call(deploymentEvents, { account: "work", deployment: "dpl_9Z" }),
    ["GET /v3/deployments/dpl_9Z/events?direction=backward&follow=0&limit=200"],
  ],
  [
    "reading a deployment's build log from the start",
    call(deploymentEvents, {
      account: "work",
      deployment: ADDRESS,
      from: "start",
      limit: 50,
    }),
    [
      "GET /v3/deployments/my-app-abc123.vercel.app/events?direction=forward&follow=0&limit=50",
    ],
  ],
  [
    "listing a project's environment variables",
    call(listEnv, { account: "work", project: PROJECT, team: "team_x9" }),
    ["GET /v10/projects/my_app-2.web/env?teamId=team_x9"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, { body: {}, status: 200 });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
