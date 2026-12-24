// What each tool may reach, judged as the door judges it: the vendor's own spelling of an address,
// through the tool's table, to the list. Nothing is started or sent.
import assert from "node:assert/strict";

import { test } from "vitest";

import { runArgv } from "../src/box.ts";
import type { ToolName } from "../src/contracts.ts";
import { maskedBody, namesCredential } from "../src/masking.ts";
import { isOpen } from "../src/open.ts";
import { TOOLS } from "../src/tools.ts";

const goes = (tool: ToolName, request: string) => {
  const [method = "", path = ""] = request.split(" ");
  const at = TOOLS[tool].at(path);
  return at !== undefined && isOpen(tool, method, at.parts);
};
const openOf = (tool: ToolName, requests: readonly string[]) =>
  requests.filter((request) => goes(tool, request));

const READS = {
  glab: [
    "GET /api/v4/user",
    "GET /api/v4/projects/a%2Fb/merge_requests/1/notes",
    "GET /api/v4/projects/a%2Fb/merge_requests/1/versions/2",
  ],
  npm: ["GET /-/whoami", "GET /@scope%2fname", "GET /-/package/a/dist-tags"],
  pscale: [
    "GET /v1/organizations",
    "GET /v1/organizations/o/databases/d/branches",
  ],
  vercel: [
    "GET /v2/user",
    "GET /v9/projects",
    "GET /teams/t",
    "GET /v3/now/aliases",
    "GET /v13/deployments/d",
  ],
} as const;
const CHANGES = {
  glab: ["PUT /api/v4/projects/1/merge_requests/2/merge"],
  npm: ["PUT /-/package/a/dist-tags/next", "PUT /@scope%2fname"],
  pscale: ["POST /v1/organizations/o/databases/d/deploy-requests/1/deploy"],
  vercel: ["POST /v10/projects/p/promote/d", "DELETE /v2/domains/d/records/r"],
} as const;

test.each(["glab", "npm", "pscale", "vercel"] as const)(
  "%s reaches what its everyday commands ask for",
  (tool) => {
    const wanted = [...READS[tool], ...CHANGES[tool]];
    assert.deepEqual(openOf(tool, wanted), wanted);
  }
);

test("nothing that hands out a key or a code is reached", () => {
  assert.deepEqual(
    openOf("vercel", [
      "GET /v1/drains",
      "GET /v1/registrar/domains/d/auth-code",
      "GET /v1/projects/p/env/e",
      "GET /v1/global-config/g/tokens",
      "POST /v1/api-keys",
      "PUT /v1/projects/p/feature-flags/sdk-keys",
      "POST /v3/user/tokens",
      "GET /v1/webhooks",
    ]),
    []
  );
  assert.deepEqual(
    openOf("pscale", [
      "POST /v1/organizations/o/service-tokens",
      "POST /v1/organizations/o/databases/d/branches/b/passwords",
      "POST /v1/organizations/o/databases/d/branches/b/roles",
    ]),
    []
  );
  assert.deepEqual(
    openOf("npm", ["GET /-/npm/v1/tokens", "PUT /-/user/org.couchdb.user:x"]),
    []
  );
});

test("nothing that charges the person, deploys on a read or runs code is reached", () => {
  assert.deepEqual(
    openOf("vercel", [
      "POST /v1/billing/buy",
      "POST /v1/registrar/domains/d/buy",
      "POST /v1/registrar/domains/d/renew",
      "POST /v1/registrar/domains/d/transfer",
      "GET /v1/integrations/deploy/prj/hook",
      "POST /v13/deployments",
      "POST /v1/sandboxes",
      "POST /v1/projects/p/unpause",
      "POST /v11/projects",
    ]),
    []
  );
  assert.deepEqual(
    openOf("pscale", [
      "POST /v1/organizations/o/databases",
      "POST /v1/organizations/o/databases/d/branches",
      "POST /v1/organizations/o/databases/d/branches/b/promote",
      "PATCH /v1/organizations/o/databases/d/branches/b/cluster",
    ]),
    []
  );
});

test("a GitLab job is not started, an npm seat not bought, a ref not written", () => {
  assert.deepEqual(
    openOf("glab", [
      "POST /api/v4/projects/1/jobs/2/retry",
      "POST /api/v4/projects/1/pipelines/2/retry",
      "GET /api/v4/projects/1/merge_requests/2/merge_ref",
    ]),
    []
  );
  assert.deepEqual(openOf("npm", ["PUT /-/org/o/user"]), []);
});

test("an ending a service ignores opens nothing", () => {
  // An address that is on the list is not under another ending, so none can stand for a closed one.
  assert.deepEqual(
    openOf("glab", [
      "GET /api/v4/projects/1/issues.json",
      "GET /api/v4/projects/1/issues.x",
      "GET /api/v4/user.json",
    ]),
    []
  );
  const closed = ["variables", "triggers", "hooks", "runners", "access_tokens"];
  assert.deepEqual(
    openOf(
      "glab",
      closed.flatMap((name) => [
        `GET /api/v4/projects/1/${name}.x`,
        `GET /api/v4/projects/1/${name}.json`,
        `GET /api/v4/projects/1/${name}%2Ejson`,
        `GET /api/v4/groups/1/${name}.x`,
      ])
    ),
    []
  );
});

test("only a package's name is taken for one", () => {
  const packages = ["GET /js-tokens", "GET /@scope%2Fname", "GET /_old"];
  assert.deepEqual(openOf("npm", packages), packages);
  assert.deepEqual(openOf("npm", ["GET /-%2Fnpm%2Fv1%2Ftokens", "GET /-"]), []);
});

test("an address in other capitals or with an ending is not the one on the list", () => {
  assert.deepEqual(
    openOf("vercel", ["GET /v2/USER", "GET /v2/user.json", "GET /v2/user/"]),
    []
  );
});

test("a credential's field is told from what only sounds like one", () => {
  const named = [
    "token",
    "tokens",
    "secrets",
    "apiKeyString",
    "keyValue",
    "tokenValue",
    "authCode",
    "Authorization",
    "support_pin",
    "privateKeys",
    "database_url",
    "inviteCode",
  ];
  assert.deepEqual(named.filter(namesCredential), named);
  const plain = [
    "next_page_token",
    "name",
    "key",
    "pinned",
    "mapping",
    "value",
  ];
  assert.deepEqual(plain.filter(namesCredential), []);
});

const masked = (text: string) =>
  Buffer.from(
    maskedBody(Buffer.from(text).toString("base64")),
    "base64"
  ).toString();

test("a runner's token is blanked in every list of projects", () => {
  // As GET /users/:id/projects answers for a project the person maintains.
  assert.equal(
    masked('[{"id":1,"runners_token":"GR-x"},{"runners_token":"GR-y"}]'),
    '[{"id":1,"runners_token":"[withheld]"},{"runners_token":"[withheld]"}]'
  );
});

test("credentials are blanked in lines of JSON and after a byte order mark too", () => {
  assert.equal(
    masked('{"a":1}\n{"token":"x"}\n'),
    '{"a":1}\n{"token":"[withheld]"}\n'
  );
  assert.equal(masked('\uFEFF{"token":"x"}'), '{"token":"[withheld]"}');
  assert.equal(masked("token: x"), "token: x");
  assert.equal(
    masked(`[{"token":"x"}]\n{"token":"y"}${" ".repeat(20)}\r\n`),
    '[{"token":"[withheld]"}]\n{"token":"[withheld]"}\n'
  );
  // Megabytes of blank lines after what begins as JSON are read once, not again and again.
  const blank = `{}${"\n".repeat(4_000_000)}`;
  assert.equal(masked(blank), blank);
  const cut = "{\n".repeat(500_000);
  assert.equal(masked(cut), cut);
});

test("a container has no network, no privilege, no log and an end", () => {
  const argv = runArgv("name", "image", 90).join(" ");
  for (const flag of [
    "--network=none",
    "--log-driver=none",
    "--read-only",
    "--cap-drop all",
    "--security-opt no-new-privileges",
    "--pull=never",
    "--rm",
    "--timeout 90",
    "--pids-limit 256",
    "--memory 1g",
  ]) {
    assert.ok(argv.includes(flag), flag);
  }
  assert.doesNotMatch(argv, /--volume|--mount|--privileged|--env/u);
  assert.match(argv, / image$/u);
});
