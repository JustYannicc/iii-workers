// The way to the rest of GitLab's REST API: any read, and the writes of api-table.ts, which ask first.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, CallFailed } from "iii-effect";
import { test } from "vitest";

import {
  api,
  apiGet,
  describeApi,
  HELD_REPORTS,
  NotOffered,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import type { Json } from "../src/json.ts";
import { lineOf } from "./change.ts";
import {
  fromSession,
  gate,
  gitlab,
  ok,
  SESSION,
  signingGate,
} from "./fixtures.ts";

type Write = typeof api.input.Type;

test("gitlab::api::get reaches any endpoint, passes GitLab's status on, and withholds credentials", async () => {
  const { run, sent } = gitlab({
    body: [{ key: "DEPLOY_KEY", masked: true, value: "s3cr3t" }],
    headers: {
      link: '<https://gitlab.example.com/api/v4/x?page=2>; rel="next"',
    },
    status: 200,
  });
  const result = await run(
    call(apiGet, {
      path: "/api/v4/projects/42/variables",
      query: { page: "1" },
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(!JSON.stringify(result.success).includes("s3cr3t"));
  assert.match(result.success.headers.link ?? "", /rel="next"/u);
  assert.equal(sent[0]?.method, "GET");
  const missing = gitlab({ body: { message: "404 Not found" }, status: 404 });
  const answered = await missing.run(
    call(apiGet, { path: "/api/v4/projects/9/wikis" })
  );
  assert.ok(answered._tag === "Success" && answered.success.status === 404);
});

const FEED = "glft-aB3_xyzzy-42";
const MAIL = "incoming+team-engine-42-aB3dE6gH9jK2mN5pQ8sT-issue@example.com";
const TOKENS = [
  [
    "an RSS feed's address",
    `https://gitlab.example.com/ada.atom?feed_token=${FEED}&x=1`,
  ],
  [
    "a calendar's address, an old token in it",
    "https://gitlab.example.com/a.ics?due=x&feed_token=aB3dE6gH9jK2mN5pQ8sT",
  ],
  ["a feed token alone", FEED],
  ["an incoming mail token", "glimt-abcdefghij0123456789"],
  ["an address that opens issues by mail", MAIL],
  ["a token in a text", "Use glrt-t1_abcdefghij0123456789 to register"],
] as const;
for (const [what, text] of TOKENS) {
  test(`gitlab::api::get blanks ${what}, at any depth`, async () => {
    const { run } = gitlab(
      ok([
        {
          a: { links: [text] },
          invite_token: "inv1te",
          runners_token: "r0nner",
        },
      ])
    );
    const result = await run(
      call(apiGet, { path: "/api/v4/users/7/projects" })
    );
    assert.ok(result._tag === "Success");
    const said = JSON.stringify(result.success.body);
    assert.match(said, /\[withheld\]/u);
    assert.doesNotMatch(said, /aB3|abcdefghij|inv1te|r0nner/u);
  });
}

test("gitlab::api::get leaves words and addresses without a token as they are", async () => {
  const body = {
    a: "glorious feed_token",
    b: "https://gitlab.example.com/a.atom?x=1",
    c: "team+engine-42@example.com",
    d: [1, null, true],
  };
  const { run } = gitlab(ok(body));
  const result = await run(call(apiGet, { path: "/api/v4/projects/42" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.body, body);
});

test("gitlab::api::get sends the path it was given byte for byte: an encoded / in an id, a blank in a name", async () => {
  const paths = [
    "/api/v4/projects/group%2Fproject/wikis",
    "/api/v4/projects/group%2Fproject/repository/files/lib%2Fclass.rb/raw",
    "/api/v4/projects/team%2Fengine/wikis/a%20page",
  ];
  const { run, sent } = gitlab({ body: [], status: 200 });
  const result = await run(
    Effect.all(paths.map((path) => call(apiGet, { path })))
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(
    sent.map((each) => each.path),
    paths
  );
});

test("gitlab::api::get reads REST only: GraphQL, secure files, Terraform state and the support PIN are not offered", async () => {
  const blocked = [
    "/api/graphql",
    "/api/v4/projects/42/secure_files/3/download",
    "/api/v4/projects/42/terraform/state/production",
    "/api/v4/projects/42/secure_files/3/download.json",
    "/api/v4/projects/42/secure_files/3/download.bin",
    "/api/v4/projects/42/secure_files.foo/3/download",
    "/api/v4/projects/42/secure_files%2F3%2Fdownload.bin",
    "/api/v4/user/support_pin",
    "/api/v4/user/support_pin.foo",
    "/api/v4/users/7/support_pin",
    // A letter encoded without need, and a part that cannot be read as text.
    "/api/v4/projects/42/variables%2Ex",
    "/api/v4/projects/42/v%61riables.%ff",
    "/api/v4/projects/42/secure_files/5/%64ownload.%ff",
    "/api/v4/projects/42/wikis/%",
  ];
  await Promise.all(
    blocked.map(async (path) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(apiGet, { path }));
      assert.equal(result._tag, "Failure", path);
      assert.equal(sent.length, 0, path);
    })
  );
});

const ARTIFACTS = "/api/v4/projects/42/jobs/7/artifacts";

test("a report gitlab::file::download refuses is not read by its type either", async () => {
  const blocked = HELD_REPORTS.flatMap((report) => [
    { file_type: report },
    { "[file_type]": report },
    { "file_type[]": report },
    { file_type: ` ${report.toUpperCase()} ` },
    { file_type: "junit", "file_type[]": report },
  ]);
  await Promise.all(
    blocked.map(async (query) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(apiGet, { path: ARTIFACTS, query }));
      assert.equal(result._tag, "Failure", JSON.stringify(query));
      assert.equal(sent.length, 0, JSON.stringify(query));
    })
  );
  // Nor where GitLab sends another read on to one.
  const moved = gitlab({
    body: null,
    headers: { location: `${ARTIFACTS}?file_type=dotenv` },
    status: 302,
  });
  const led = await moved.run(call(apiGet, { path: "/api/v4/version" }));
  assert.ok(led._tag === "Failure" && led.failure instanceof NotOffered);
  assert.equal(moved.sent.length, 1);
});

test("other reports are read by their type, and a query may hold those words elsewhere", async () => {
  const { run, sent } = gitlab(ok({ vulnerabilities: [] }));
  const queries = [{ file_type: "sast" }, { search: "dotenv" }];
  const result = await run(
    Effect.all(queries.map((query) => call(apiGet, { path: ARTIFACTS, query })))
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(
    sent.map(({ query }) => query),
    queries
  );
});

test("connect withholds credentials by endpoint, and leaves fields that only share their names", async () => {
  const answers = new Map(
    Object.entries({
      "/api/v4/projects/42": { id: 42, runners_token: "GR-secret" },
      "/api/v4/projects/42/repository/files/renovate.json/raw": {
        token: "kept",
        value: 3,
      },
      "/api/v4/projects/42/triggers": [{ id: 1, token: "trigger-secret" }],
      "/api/v4/projects/42/variables": [{ key: "A", value: "var-secret" }],
      "/api/v4/projects/team%2Fsub%2Fengine/variables/A": {
        key: "A",
        value: "var-secret",
      },
      "/api/v4/projects/42/dora/metrics": [{ date: "2026-12-01", value: 4 }],
      "/api/v4/applications": [{ id: 1, secret: "app-secret" }],
      "/api/v4/user/applications": [{ id: 2, secret: "own-app-secret" }],
      "/api/v4/users/7/projects": [{ id: 42, runners_token: "GR-secret" }],
      "/api/v4/users/7/custom_attributes": [{ key: "team", value: "core" }],
      "/api/v4/users/7/whatever": { access_token: "oauth-secret" },
      "/api/v4/application/settings": {
        akismet_api_key: "akismet-secret",
        home_page_url: "x",
      },
    })
  );
  const { run } = gitlab((request) => ok(answers.get(request.path)));
  const read = async (path: string) => {
    const result = await run(call(apiGet, { path }));
    assert.ok(result._tag === "Success", path);
    return JSON.stringify(result.success.body);
  };
  const secrets = [
    ["/api/v4/projects/42", "GR-secret"],
    ["/api/v4/projects/42/triggers", "trigger-secret"],
    ["/api/v4/projects/42/variables", "var-secret"],
    ["/api/v4/projects/team%2Fsub%2Fengine/variables/A", "var-secret"],
    ["/api/v4/applications", "app-secret"],
    ["/api/v4/user/applications", "own-app-secret"],
    ["/api/v4/users/7/projects", "GR-secret"],
    ["/api/v4/users/7/whatever", "oauth-secret"],
    ["/api/v4/application/settings", "akismet-secret"],
  ] as const;
  const bodies = await Promise.all(
    secrets.map(async ([path]) => await read(path))
  );
  for (const [index, [path, secret]] of secrets.entries()) {
    assert.ok(!(bodies[index] ?? secret).includes(secret), path);
  }
  assert.match(
    await read("/api/v4/projects/42/repository/files/renovate.json/raw"),
    /"token":"kept","value":3/u
  );
  assert.match(await read("/api/v4/projects/42/dora/metrics"), /"value":4/u);
  assert.match(
    await read("/api/v4/users/7/custom_attributes"),
    /"value":"core"/u
  );
});

test("a credential endpoint spelled so connect would not see it is refused", async () => {
  const spelled = [
    "/api/v4/projects/42/variables.json",
    "/api/v4/projects/42/triggers.json",
    "/api/v4/admin%2Fci%2Fvariables",
    "/api/v4/user%2Fpersonal_access_tokens",
    "/api/v4/application%2Fsettings.json",
    "/api/v4/projects/42/variables.JSON",
    "/api/v4/projects/team%2Fengine/variables.foo",
    "/api/v4/projects/team%2Fengine/variables.txt",
    "/api/v4/projects/team%2Fengine/variables.foo.bar",
    "/api/v4/projects/team%2Fengine/variables.foo/DEPLOY_KEY",
    "/api/v4/projects/42/triggers.foo",
    "/api/v4/projects/42/triggers.foo/3",
    "/api/v4/projects/42/pipelines/9/variables.xml",
    "/api/v4/groups/team/runners.foo",
    "/api/v4/personal_access_tokens.foo",
    "/api/v4/projects/42/variables.x%2FKEY",
    "/api/v4/application.x/settings",
    "/api/v4/user/applications.x",
  ];
  await Promise.all(
    spelled.map(async (path) => {
      const { run, sent } = gitlab(ok([]));
      const result = await run(call(apiGet, { path }));
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered,
        path
      );
      assert.equal(sent.length, 0, path);
    })
  );
  // A group or project by its encoded path, and a file called something.json, are fine.
  const plain = [
    "/api/v4/projects/team%2Fengine/variables",
    "/api/v4/projects/42/repository/files/package.json",
    "/api/v4/projects/42/repository/branches/variables.foo",
    "/api/v4/projects/42/variablesets.foo",
    // An id holding an encoded / is one segment to GitLab, whatever its last word.
    "/api/v4/projects/platform%2Fservices/issues",
    "/api/v4/projects/infra%2Frunners/merge_requests",
    "/api/v4/groups/acme%2Fapplications/members",
    "/api/v4/projects/1%2Fvariables.json",
  ];
  await Promise.all(
    plain.map(async (path) => {
      const { run, sent } = gitlab(ok({}));
      await run(call(apiGet, { path }));
      assert.equal(sent.length, 1, path);
    })
  );
});

/** What becomes of a write the person approved: its failure, or undefined, and how much was sent. */
const approved = async (input: Write) => {
  gate.decide("person_allows", SESSION, api.id, input);
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(api, input, fromSession));
  return {
    failure: result._tag === "Failure" ? result.failure : undefined,
    sent: sent.length,
  };
};

const P = "/api/v4/projects/team%2Fengine";
const G = "/api/v4/groups/team";

const REFUSED: readonly (readonly [string, Write, RegExp])[] = [
  ...[
    ["a number", "/api/v4/projects/42/wikis/home"],
    [
      "a number GitLab reads a format after",
      "/api/v4/projects/42.json/wikis/home",
    ],
    ["a group's number", "/api/v4/groups/7/labels/bug"],
    [
      "a name GitLab gives no project",
      "/api/v4/projects/team%2Fengine.git/wikis/home",
    ],
  ].map(
    ([what = "", path = ""]) =>
      [
        `a project or group by ${what}`,
        { method: "DELETE", path },
        /by its full path with each \/ as %2F, such as team%2Fengine, never by its number/u,
      ] as const
  ),
  ...[
    [
      "a line end after a number",
      "/api/v4/projects/42%0Ateam%2Fengine/wikis/home",
    ],
    ["a plain letter encoded", "/api/v4/projects/%74%65am%2Fengine/wikis/home"],
    ["an encoded word", "/api/v4/%70rojects/team%2Fengine/wikis/home"],
    [
      "an encoding in small letters",
      "/api/v4/projects/team%2fengine/wikis/home",
    ],
    [
      "an encoding of an encoding's %",
      "/api/v4/projects/team%2Fengine/wikis/%",
    ],
    ["a trailing /", `${P}/wikis/home/`],
    ["an empty part", `${P}//wikis/home`],
    ["parts that climb", "/api/v4/../../oauth/token"],
    ["encoded parts that climb", "/api/v4/projects/%2e%2e/x"],
    ["parts that climb, half encoded", "/api/v4/.%2e/.%2e/oauth/token/info"],
    ["a dot part", "/api/v4/./x"],
    ["a backslash", "/api/v4/a\\b"],
    ["a query", "/api/v4/x?private_token=a"],
    ["another API", "/api/graphql"],
    ["another version", "/api/v5/x"],
    ["what is no API", "/oauth/token"],
  ].map(
    ([what = "", path = ""]) =>
      [
        `a path with ${what}`,
        { method: "DELETE", path },
        /write the path in its one form/u,
      ] as const
  ),
  ...(
    [
      ["a transfer", "PUT", `${P}/transfer`],
      ["a shared project taken back", "DELETE", `${P}/share/7`],
      ["a group's variable", "POST", `${G}/variables`],
      ["a group's member", "POST", "/api/v4/groups/team/members"],
      ["a member with a format after it", "POST", `${P}/members.json`],
      ["an endpoint behind an encoded /", "DELETE", `${P}/hooks%2F7`],
      ["an endpoint in capitals", "DELETE", `${P}/Labels/bug`],
      ["a protected tag", "DELETE", `${P}/protected_tags/v1`],
      ["a webhook", "POST", `${P}/hooks`],
      ["an integration", "DELETE", `${P}/integrations/slack`],
      ["a mirror", "POST", `${P}/remote_mirrors`],
      ["a token", "DELETE", `${P}/access_tokens/3`],
      ["a trigger", "POST", `${P}/triggers`],
      ["a key for Git", "POST", "/api/v4/user/keys"],
      ["another user", "DELETE", "/api/v4/users/7"],
      ["the instance", "PUT", "/api/v4/application/settings"],
      [
        "a suggestion, which names no project",
        "PUT",
        "/api/v4/suggestions/5/apply",
      ],
      ["a label by its number", "DELETE", `${P}/labels/7`],
      [
        "a flag with an ending GitLab drops",
        "DELETE",
        `${P}/feature_flags/new-home.old`,
      ],
      ["a new feature flag", "POST", `${P}/feature_flags`],
      ["housekeeping", "POST", `${P}/housekeeping`],
      ["what nobody here knows", "POST", `${P}/whatever`],
    ] as const
  ).map(
    ([what, method, path]) =>
      [
        what,
        { method, path },
        /is not one gitlab::api knows the effect of/u,
      ] as const
  ),
  ...(
    [
      ["PUT", `${P}/merge_requests/12/merge`, "mr::merge"],
      ["POST", `${P}/merge_requests/12/approve`, "mr::approve"],
      ["POST", `${P}/issues/3/notes`, "issue::comment"],
      ["DELETE", `${P}/repository/branches/fix%2Fthing`, "branch::delete"],
      ["POST", `${P}/repository/commits`, "repo::commit"],
      ["POST", `${P}/repository/files/a.txt`, "repo::commit"],
      ["DELETE", `${P}/variables/A`, "variable::delete"],
      ["POST", `${P}/pipelines/900/retry`, "pipeline::retry"],
    ] as const
  ).map(
    ([method, path, own]) =>
      [
        `what gitlab::${own} does`,
        { body: { force: true, start_branch: "main" }, method, path },
        new RegExp(`use .*gitlab::${own}`, "u"),
      ] as const
  ),
  [
    "a project for somebody else",
    { body: { name: "x" }, method: "POST", path: "/api/v4/projects/user/7" },
    /name the project in the path by its full path/u,
  ],
  [
    "a field its entry does not have",
    {
      body: { content: "x", title: "a", visibility: "public" },
      method: "POST",
      path: `${P}/wikis`,
    },
    /takes no field visibility here, only content, format, title/u,
  ],
  [
    "a field another function changes",
    {
      body: { title: "x" },
      method: "PUT",
      path: `${P}/issues/3`,
      now: { issue: "a" },
    },
    /takes no field title here.*gitlab::issue::edit changes the rest/u,
  ],
  [
    "an unknown field beside the wiki fields",
    {
      body: { content: "private page", privateColumn: true, title: "Draft" },
      method: "POST",
      path: `${P}/wikis`,
    },
    /takes no field … here, only content, format, title/u,
  ],
  [
    "a field whose name is a caller's text",
    {
      body: { 'title "x". As account': "x" },
      method: "PUT",
      path: `${P}/wikis/home`,
    },
    /takes no field of that name here/u,
  ],
  [
    "a value of another kind",
    {
      body: { content: { a: 1 }, title: "a" },
      method: "POST",
      path: `${P}/wikis`,
    },
    /its field content takes a text/u,
  ],
  [
    "a write without what GitLab needs",
    { body: { title: "a" }, method: "POST", path: `${P}/wikis` },
    /it needs the field content/u,
  ],
  [
    "a milestone with a comma, which GitLab reads as two",
    {
      body: { milestones: ["a,b"], tag_name: "v1" },
      method: "POST",
      path: `${P}/releases`,
    },
    /its field milestones takes a list of names, none with a comma/u,
  ],
  [
    "a change of nothing",
    { method: "PUT", path: `${P}/labels/bug` },
    /it changes nothing/u,
  ],
  [
    "a body that is no object",
    { body: ["x"], method: "PUT", path: `${P}/wikis/home` },
    /its body is no JSON object/u,
  ],
  [
    "a number nobody named",
    { method: "DELETE", path: `${P}/milestones/7` },
    /give now\["milestone"\]/u,
  ],
  [
    "a name for nothing",
    { method: "DELETE", now: { milestone: "a" }, path: `${P}/wikis/home` },
    /now takes nothing for this write/u,
  ],
  [
    "somebody let into a project",
    { body: { user_id: 8 }, method: "POST", path: `${P}/members` },
    /gitlab::member::add/u,
  ],
  [
    "a new project",
    { method: "POST", path: "/api/v4/projects" },
    /gitlab::project::create or gitlab::project::create-in-group/u,
  ],
  [
    "a project's settings",
    { body: { name: "x" }, method: "PUT", path: P },
    /gitlab::project::edit for its name.*gitlab::project::change-address.*gitlab::project::change-merging.*gitlab::project::change-features.*a person changes in GitLab/u,
  ],
  [
    "a project put away",
    { method: "POST", path: `${P}/archive` },
    /gitlab::project::archive/u,
  ],
  [
    "a project brought back",
    { method: "POST", path: `${P}/unarchive` },
    /gitlab::project::unarchive/u,
  ],
  [
    "a project deleted",
    { method: "DELETE", path: P },
    /gitlab::project::delete/u,
  ],
  [
    "a project deleted at once",
    {
      body: { full_path: "team/engine", permanently_remove: true },
      method: "DELETE",
      path: P,
    },
    /gitlab::project::delete/u,
  ],
  [
    "a deleted project brought back",
    { method: "POST", path: `${P}/restore` },
    /gitlab::project::restore/u,
  ],
  [
    "a branch protected",
    { method: "POST", path: `${P}/protected_branches` },
    /gitlab::branch::protect/u,
  ],
  [
    "a branch unprotected",
    { method: "DELETE", path: `${P}/protected_branches/main` },
    /gitlab::branch::change-protection or gitlab::branch::unprotect/u,
  ],
  [
    "somebody invited",
    { method: "POST", path: `${P}/invitations` },
    /gitlab::invitation::create/u,
  ],
  [
    "an invitation taken back",
    { method: "DELETE", path: `${P}/invitations/a%40example.com` },
    /gitlab::invitation::delete/u,
  ],
  [
    "a request let in",
    { method: "PUT", path: `${P}/access_requests/8/approve` },
    /gitlab::access-request::approve/u,
  ],
  [
    "a request turned down",
    { method: "DELETE", path: `${P}/access_requests/8` },
    /gitlab::access-request::deny/u,
  ],
  [
    "somebody taken out of a project",
    { method: "DELETE", path: `${P}/members/8` },
    /gitlab::member::update or gitlab::member::remove/u,
  ],
  [
    "a command in a comment",
    {
      body: { body: "x\n/merge" },
      method: "PUT",
      now: { comment: "a", "comment's author": "ada", "merge request": "b" },
      path: `${P}/merge_requests/12/notes/5`,
    },
    /use gitlab::mr::merge/u,
  ],
  [
    "a command in a draft that is published",
    {
      method: "PUT",
      now: { draft: "x\n/close", "merge request": "b" },
      path: `${P}/merge_requests/12/draft_notes/5/publish`,
    },
    /begins with \/close/u,
  ],
];
for (const [what, input, why] of REFUSED) {
  test(`gitlab::api refuses ${what}: ${input.path}, approved or not, and says why`, async () => {
    const { failure, sent } = await approved(input);
    assert.match(String(failure), why);
    assert.equal(sent, 0);
    assert.match(await lineOf(describeApi, input), /^This will be refused: /u);
  });
}

test("an address with a login in it is refused, and never shown", async () => {
  const input: Write = {
    body: {
      name: "a",
      // check-public: allow-next-line a made-up address with a login, which the test proves is refused
      url: "https://user:s3cr3t@git.example.com/a.git",
    },
    method: "POST",
    path: `${P}/releases/v1/assets/links`,
  };
  const { failure, sent } = await approved(input);
  const line = await lineOf(describeApi, input);
  assert.match(
    line,
    /^This will be refused: its field url takes a web address/u
  );
  assert.ok(!`${line}${String(failure)}`.includes("s3cr3t"));
  assert.equal(sent, 0);
});

test("a write with more than can be shown is refused, never told by its fields' names", async () => {
  const input: Write = {
    body: { description: "x", name: "n".repeat(300), color: "red" },
    method: "POST",
    path: `${P}/labels`,
  };
  assert.match(
    await lineOf(describeApi, input),
    /^This will be refused: the person could not read all/u
  );
  const { sent } = await approved(input);
  assert.equal(sent, 0);
});

const comment = {
  author: { username: "ada" },
  body: "Seen",
};
const onComment: Write = {
  body: { body: "Fixed, @eve" },
  method: "PUT",
  now: { comment: "Seen", "comment's author": "ada", issue: "Broken" },
  path: `${P}/issues/3/notes/5`,
};
const has = ({ path }: Sent) =>
  ok(path.endsWith("/issues/3") ? { title: "Broken" } : comment);

test("gitlab::api reads what a number stands for, changes it once approved, and hands back what was there", async () => {
  assert.equal(
    await lineOf(describeApi, onComment),
    'GitLab: Change the comment "Seen" (5) of "ada" on the issue #3 "Broken" of team/engine: body "Fixed, @eve". Tells @eve. All who see it read it. As default account'
  );
  gate.allow(api, onComment, SESSION);
  const { run, sent } = gitlab((request) =>
    request.method === "GET" ? has(request) : ok({ id: 5 })
  );
  const result = await run(call(api, onComment, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    [result.success.body, result.success.before],
    [{ id: 5 }, comment]
  );
  assert.deepEqual(sent.map(wentTo), [
    `GET ${P}/issues/3`,
    `GET ${P}/issues/3/notes/5`,
    `PUT ${P}/issues/3/notes/5`,
  ]);
  assert.deepEqual(sent.at(-1)?.body, { body: "Fixed, @eve" });
});

const UNSURE: readonly (readonly [string, (sent: Sent) => Answer, string])[] = [
  [
    "a number that names something else",
    (sent) =>
      sent.path.endsWith("/issues/3") ? ok({ title: "Other" }) : has(sent),
    "reads_otherwise",
  ],
  [
    "a comment somebody else wrote",
    (sent) =>
      sent.path.endsWith("/5")
        ? ok({ ...comment, author: { username: "eve" } })
        : has(sent),
    "reads_otherwise",
  ],
  ["an answer that does not say its name", () => ok({}), "reads_otherwise"],
  [
    "a thing it may not read",
    () => ({ body: { message: "403 Forbidden" }, status: 403 }),
    "not_found",
  ],
];
for (const [what, answer, reason] of UNSURE) {
  test(`gitlab::api changes nothing for ${what}`, async () => {
    gate.allow(api, onComment, SESSION);
    const { run, sent } = gitlab(answer);
    const result = await run(call(api, onComment, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.reason, reason);
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

test("gitlab::api hands on GitLab's own answer, a refusal included", async () => {
  const input: Write = { method: "DELETE", path: `${P}/wikis/home` };
  gate.allow(api, input, SESSION);
  const { run } = gitlab(({ method }) =>
    method === "GET"
      ? ok({ content: "# Home", slug: "home", title: "Home" })
      : { body: { message: "403 Forbidden" }, status: 403 }
  );
  const result = await run(call(api, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [result.success.status, result.success.body],
    [403, { message: "403 Forbidden" }]
  );
});

test("a write GitLab says is so already is answered, not taken for one nobody can tell of", async () => {
  const input: Write = { method: "POST", path: `${P}/star` };
  gate.allow(api, input, SESSION);
  const { run, sent } = gitlab(({ method }) =>
    method === "GET"
      ? ok({ id: 42, path_with_namespace: "team/engine" })
      : { body: null, status: 304 }
  );
  const result = await run(call(api, input, fromSession));
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual([result.success.status, result.success.body], [304, null]);
  assert.equal(sent.filter(({ method }) => method === "POST").length, 1);
});

test("a draft tells nobody until it is published, and then whom it mentions", async () => {
  const draft = `${P}/merge_requests/12/draft_notes`;
  const now = { "merge request": "Fix" };
  assert.equal(
    await lineOf(describeApi, {
      body: { note: "Ask @ada" },
      method: "POST",
      now,
      path: draft,
    }),
    'GitLab: Write a draft comment on MR !12 "Fix" of team/engine: note "Ask @ada". Only the account sees it until it is published; others may see that its review began. As default account'
  );
  assert.match(
    await lineOf(describeApi, {
      method: "PUT",
      now: { ...now, draft: "Ask @ada" },
      path: `${draft}/5/publish`,
    }),
    /\. Tells @ada\. Tells followers\. Resolves or reopens /u
  );
});

/** What becomes of an approved write when GitLab answers every read with this. */
const onReading = async (input: Write, there: Json) => {
  gate.allow(api, input, SESSION);
  const { run, sent } = gitlab(({ method }) =>
    ok(method === "GET" ? there : {})
  );
  const result = await run(call(api, input, fromSession));
  return {
    reason:
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
        ? result.failure.reason
        : result._tag,
    went: sent.map(wentTo),
  };
};

const NOT_IT: readonly (readonly [string, Write, Json, string])[] = [
  [
    "a label of the project's group",
    { method: "DELETE", path: `${P}/labels/bug` },
    { id: 7, is_project_label: false, name: "bug" },
    "not_its_own",
  ],
  [
    "whatever has the number a label's name begins with",
    { method: "DELETE", path: `${P}/labels/12%20-%20critical` },
    { id: 12, is_project_label: true, name: "docs" },
    "reads_otherwise",
  ],
  [
    "a label GitLab does not name",
    { method: "DELETE", path: `${P}/labels/bug` },
    { id: 7 },
    "reads_otherwise",
  ],
  [
    "a wiki page written in other capitals",
    { method: "DELETE", path: `${P}/wikis/home` },
    { slug: "Home" },
    "reads_otherwise",
  ],
  [
    "a feature flag of another name",
    { body: { active: true }, method: "PUT", path: `${P}/feature_flags/a` },
    { name: "b" },
    "reads_otherwise",
  ],
  [
    "a release of another tag",
    { method: "DELETE", path: `${P}/releases/v1` },
    { name: "v1", tag_name: "v2" },
    "reads_otherwise",
  ],
];
for (const [what, input, there, reason] of NOT_IT) {
  test(`gitlab::api changes nothing when the path reaches ${what}`, async () => {
    const { reason: why, went } = await onReading(input, there);
    assert.equal(why, reason);
    assert.ok(went.every((one) => one.startsWith("GET ")));
  });
}

test("a label is read among the project's own or the group's own, and changed by the number read", async () => {
  const project = await onReading(
    { method: "DELETE", path: `${P}/labels/a%2Fb` },
    { id: 7, is_project_label: true, name: "a/b" }
  );
  assert.deepEqual(project.went, [
    `GET ${P}/labels/a%2Fb?include_ancestor_groups=false`,
    `DELETE ${P}/labels/7`,
  ]);
  const group = await onReading(
    { body: { color: "red" }, method: "PUT", path: `${G}/labels/bug` },
    { id: 8, name: "bug" }
  );
  assert.deepEqual(group.went, [
    `GET ${G}/labels/bug?include_ancestor_groups=false`,
    `PUT ${G}/labels/8`,
  ]);
});

/** What the engine says of a failed call, which nobody is told. */
const ENGINE_SAID = "the engine's own words";
/** What an approved write says when connect does not answer its requests of this method. */
const onSilence = async (method: "DELETE" | "GET") => {
  const input = { method: "DELETE", path: `${P}/labels/bug` } as const;
  gate.allow(api, input, SESSION);
  const asked: string[] = [];
  const { run } = gitlab(ok({ id: 7, is_project_label: true, name: "bug" }), {
    intercept: ({ functionId, payload }, proceed) => {
      if (
        functionId !== "connect::request" ||
        !JSON.stringify(payload).includes(`"method":"${method}"`)
      ) {
        return proceed;
      }
      asked.push(method);
      return Effect.fail(
        new CallFailed({ code: "TIMEOUT", functionId, message: ENGINE_SAID })
      );
    },
  });
  const result = await run(call(api, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ServiceUnavailable);
  assert.deepEqual(asked, [method]);
  assert.ok(!String(result.failure).includes(ENGINE_SAID));
  return result.failure.reason;
};
test("a write connect did not answer may have been made, and a read before one says nothing of it", async () => {
  assert.equal(
    await onSilence("DELETE"),
    "connect did not answer. Nobody can tell whether the change was made: look before sending it again."
  );
  assert.equal(await onSilence("GET"), "connect did not answer");
});

/** The line of an environment's stop with this body. */
const stopLine = async (body?: Json) =>
  await lineOf(describeApi, {
    ...(body === undefined ? undefined : { body }),
    method: "POST",
    now: { environment: "review" },
    path: `${P}/environments/3/stop`,
  });

test("a forced stop of an environment says its stop jobs do not run, any other that they do", async () => {
  const forced = await stopLine({ force: true });
  assert.match(forced, /: force true\. Its stop jobs do NOT run/u);
  assert.doesNotMatch(forced, /May deploy|Its stop jobs run/u);
  for (const line of [await stopLine(), await stopLine({ force: false })]) {
    assert.match(line, /\. Its stop jobs run\. .*May deploy/u);
  }
});

test("a rebase that skips CI says that it runs no pipeline, any other what one may run", async () => {
  const rebase = {
    method: "PUT" as const,
    now: { "merge request": "Fix" },
    path: `${P}/merge_requests/12/rebase`,
  };
  const skipping = await lineOf(describeApi, {
    ...rebase,
    body: { skip_ci: true },
  });
  assert.match(skipping, /Runs no pipeline unless a policy forces one/u);
  assert.doesNotMatch(skipping, /fork|deploy/u);
  assert.match(await lineOf(describeApi, rebase), /fork's code.*May deploy/u);
});

const Asked = Schema.Struct({ method: Schema.String });

/** Deletes a page on the person's approval, while connect never takes the first request with `method`. */
const removingWhile = async (method: "DELETE" | "GET") => {
  const input: Write = {
    method: "DELETE",
    path: "/api/v4/projects/team%2Fengine/wikis/home",
  };
  const steps: string[] = [];
  gate.clear();
  signingGate();
  gate.allow(api, input, SESSION);
  const { run } = gitlab(
    (asked) =>
      asked.method === "GET"
        ? ok({ id: 42, path_with_namespace: "team/engine", slug: "home" })
        : { body: null, status: 204 },
    {
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId !== "connect::request") {
          return proceed;
        }
        const asked = Schema.decodeUnknownSync(Asked)(payload);
        const isFirst = !steps.includes(asked.method);
        steps.push(asked.method);
        return isFirst && asked.method === method
          ? Effect.fail(
              new CallFailed({
                code: "caller_unanswered",
                functionId,
                message: "the engine did not say who called",
              })
            )
          : proceed;
      },
    }
  );
  const result = await run(call(api, input, fromSession));
  return { steps, tag: result._tag };
};

test("a look connect never took goes again under the same approval, and a write does not", async () => {
  const look = await removingWhile("GET");
  assert.equal(look.tag, "Success");
  assert.deepEqual(look.steps.slice(0, 2), ["GET", "GET"]);
  assert.equal(look.steps.filter((step) => step === "DELETE").length, 1);
  const write = await removingWhile("DELETE");
  assert.equal(write.tag, "Failure");
  assert.equal(write.steps.filter((step) => step === "DELETE").length, 1);
});
