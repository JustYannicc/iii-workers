// How linked merge requests and issues stand, and the merge requests of a branch: which account
// is asked, what is counted, and when the call fails instead of leaving something out.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { findLinkedItems, readLinkedItems } from "../src/contracts.ts";
import { accountAt, gitlabWith, ok, project } from "./fixtures.ts";

const item = (
  kind: string,
  key: string,
  over: Record<string, string> = {}
) => ({
  host: "gitlab.com",
  id: `${kind}:${key}`,
  key,
  kind,
  scope: "acme/shop",
  ...over,
});

type Fields = Readonly<Record<string, Schema.Json>>;

const mr = (over: Fields = {}) => ({
  diffHeadSha: "c0ffee",
  draft: false,
  headPipeline: null,
  iid: "12",
  sourceProject: { fullPath: "acme/shop" },
  state: "opened",
  title: "Fix the till",
  webUrl: "https://gitlab.com/acme/shop/-/merge_requests/12",
  ...over,
});

const jobs = (...nodes: [status: string, allowFailure?: boolean][]) => ({
  headPipeline: {
    jobs: {
      count: nodes.length,
      nodes: nodes.map(([status, allowFailure = false]) => ({
        allowFailure,
        status,
      })),
    },
  },
});

const shows = (mrs: (Fields | null)[], issues: Fields[] = []) =>
  ok({
    data: {
      project: { issues: { nodes: issues }, mergeRequests: { nodes: mrs } },
    },
  });

const variablesOf = (sent: Sent | undefined) =>
  Schema.decodeUnknownSync(
    Schema.Struct({ variables: Schema.Record(Schema.String, Schema.Unknown) })
  )(sent?.body).variables;

const readOne = async (node: Fields) => {
  const { run } = gitlabWith(() => shows([node]));
  const result = await run(
    call(readLinkedItems, { items: [item("pull_request", "12")] })
  );
  assert.ok(result._tag === "Success");
  return result.success.items[0];
};

test("items of one project take one query, and what GitLab doesn't show is left out", async () => {
  const { run, sent } = gitlabWith(() =>
    shows(
      [mr({ title: " Fix\nthe till " }), null],
      [{ iid: "7", state: "closed", title: "It is blank" }]
    )
  );
  const result = await run(
    call(readLinkedItems, {
      items: [
        item("issue", "7"),
        item("pull_request", "12", { scope: "Acme/Shop" }),
        item("pull_request", "99"),
        // Of another kind, no number, and no path of a project.
        item("epic", "3"),
        item("issue", "0"),
        item("issue", "7", { id: "x", scope: "42" }),
      ],
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.items, [
    { id: "issue:7", state: { category: "closed" }, title: "It is blank" },
    {
      id: "pull_request:12",
      state: { category: "open" },
      title: "Fix the till",
    },
  ]);
  // GitLab answered, and showed nothing of the others.
  assert.deepEqual(result.success.unread, []);
  // One that is gone is in no list, one nobody can be asked about says why.
  assert.deepEqual(
    result.success.refused.map(({ id, reason }) => [id, reason]),
    [
      ["epic:3", "invalid_kind"],
      ["issue:0", "invalid_key"],
      ["x", "invalid_scope"],
    ]
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.path, "/api/graphql");
  assert.deepEqual(variablesOf(sent[0]), {
    issues: ["7"],
    mrs: ["12", "99"],
    project: "acme/shop",
    withIssues: true,
    withMrs: true,
  });
});

test("a query that GitLab sends on is not followed: the call fails, and says of no item that it is gone", async () => {
  for (const location of ["https://other.example.com/", "/api/v4/user"]) {
    const { run, sent } = gitlabWith(() => ({
      body: null,
      headers: { location },
      status: 302,
    }));
    // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
    const result = await run(
      call(readLinkedItems, { items: [item("pull_request", "12")] })
    );
    assert.equal(result._tag, "Failure", location);
    assert.ok(sent.every(({ redirects }) => redirects === "none"));
  }
});

test("an item is asked of the account on its host, and of nobody without one", async () => {
  const { run, sent } = gitlabWith(
    () => shows([mr()]),
    [
      accountAt("old", "git.example.com", "needs_sign_in"),
      accountAt("work", "git.example.com"),
    ]
  );
  const there = item("pull_request", "12", { host: "Git.example.com" });
  const elsewhere = item("pull_request", "12", { id: "y" });
  const result = await run(
    call(readLinkedItems, { items: [there, elsewhere] })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map(({ id }) => id),
    ["pull_request:12"]
  );
  assert.deepEqual(
    result.success.refused.map(({ id, reason }) => [id, reason]),
    [["y", "other_host"]]
  );
  assert.deepEqual(
    sent.map((each) => each.account),
    ["work"]
  );
});

test("what one account isn't shown, or can't ask, another on the host is asked for", async () => {
  const both = [accountAt("one", "gitlab.com"), accountAt("two", "gitlab.com")];
  const items = [item("pull_request", "12"), item("pull_request", "13")];
  const refused = { body: { message: "403 Forbidden" }, status: 403 };
  for (const first of [shows([mr()]), refused]) {
    const { run, sent } = gitlabWith(
      ({ account: name }) =>
        name === "one" ? first : shows([mr(), mr({ iid: "13" })]),
      both
    );
    // oxlint-disable-next-line no-await-in-loop -- each stand-in keeps what it was sent.
    const result = await run(call(readLinkedItems, { items }));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.items.length, 2);
    assert.deepEqual(
      sent.map((each) => each.account),
      ["one", "two"]
    );
  }
});

test("a GitLab that never answers with jobs answers without counts", async () => {
  for (const message of [
    // Before 15.2.
    "Field 'jobs' doesn't accept argument 'retried'",
    "Query has complexity of 251, which exceeds max complexity of 250",
  ]) {
    const { run, sent } = gitlabWith((each) =>
      JSON.stringify(each.body).includes("retried")
        ? ok({ errors: [{ message }] })
        : shows([mr()])
    );
    // oxlint-disable-next-line no-await-in-loop -- each stand-in keeps what it was sent.
    const result = await run(
      call(readLinkedItems, { items: [item("pull_request", "12")] })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.items[0]?.title, "Fix the till");
    assert.equal(sent.length, 2);
    // No issue was asked for, and GitLab reads an empty list as all of them.
    assert.equal(variablesOf(sent[0]).withIssues, false);
  }
});

test("what GitLab fails on for now is unread, and never one without counts", async () => {
  const counted = mr(jobs(["FAILED"]));
  const bare = mr({ iid: "13" });
  const errors = [{ message: "Timeout on validation of query" }];
  const items = [
    item("pull_request", "12"),
    item("pull_request", "13"),
    item("issue", "7"),
    item("issue", "8"),
  ];
  // It keeps a part back: counts may be missing for that reason alone.
  const part = gitlabWith(() =>
    ok({
      data: {
        project: {
          issues: { nodes: [{ iid: "7", state: "opened", title: "Blank" }] },
          mergeRequests: { nodes: [counted, bare] },
        },
      },
      errors,
    })
  );
  const read = await part.run(call(readLinkedItems, { items }));
  assert.ok(read._tag === "Success");
  assert.deepEqual(
    read.success.items.map(({ id }) => id),
    ["pull_request:12", "issue:7"]
  );
  assert.deepEqual(read.success.unread, ["pull_request:13", "issue:8"]);
  // It gives nothing: that is no reason to ask again without the jobs.
  const all = gitlabWith((sent) =>
    JSON.stringify(sent.body).includes("retried")
      ? ok({ data: null, errors })
      : shows([bare])
  );
  const none = await all.run(call(readLinkedItems, { items }));
  assert.ok(none._tag === "Failure");
  assert.equal(all.sent.length, 1);
});

test("an error hides only what it is about", async () => {
  const items = [
    item("pull_request", "12"),
    item("pull_request", "13"),
    item("issue", "7"),
  ];
  const read = async (
    path: readonly (string | number)[],
    issues: Schema.Json,
    old = false
  ) => {
    const { run } = gitlabWith((sent) =>
      old && JSON.stringify(sent.body).includes("retried")
        ? ok({ errors: [{ message: "no argument 'retried'" }] })
        : ok({
            data: {
              project: {
                issues,
                mergeRequests: { nodes: [mr(), mr({ iid: "13" })] },
              },
            },
            errors: [{ message: "Internal server error", path }],
          })
    );
    const result = await run(call(readLinkedItems, { items }));
    assert.ok(result._tag === "Success");
    const { items: found, unread } = result.success;
    return { found: found.map(({ id }) => id), unread };
  };
  const issue = { nodes: [{ iid: "7", state: "opened", title: "Blank" }] };
  // Neither merge request has a pipeline, and nothing says that GitLab failed on one.
  const noIssues = {
    found: ["pull_request:12", "pull_request:13"],
    unread: ["issue:7"],
  };
  assert.deepEqual(await read(["project", "issues"], null), noIssues);
  assert.deepEqual(await read(["project", "issues"], null, true), noIssues);
  // It failed on the second one's pipeline.
  assert.deepEqual(
    await read(["project", "mergeRequests", "nodes", 1, "headPipeline"], issue),
    { found: ["pull_request:12", "issue:7"], unread: ["pull_request:13"] }
  );
});

test("a state says what became of it", async () => {
  const cases = [
    [{}, "open"],
    [{ draft: true }, "draft"],
    [{ state: "merged" }, "merged"],
    // A draft that was closed is closed.
    [{ draft: true, state: "closed" }, "closed"],
    [{ state: "locked" }, "open"],
  ] as const;
  const found = await Promise.all(
    cases.map(async ([over]) => await readOne(mr(over)))
  );
  assert.deepEqual(
    found.map((each) => each?.state.category),
    cases.map(([, category]) => category)
  );
});

test("jobs count as GitLab judges the pipeline by them", async () => {
  const found = await readOne(
    mr(
      jobs(
        ["SUCCESS"],
        ["FAILED"],
        ["FAILED", true],
        ["CANCELED"],
        ["CANCELED", true],
        ["RUNNING"],
        ["PENDING"],
        // Delayed: it starts by itself.
        ["SCHEDULED"],
        ["SKIPPED"],
        ["MANUAL"]
      )
    )
  );
  assert.deepEqual(found?.checks, {
    failed: 2,
    passed: 3,
    running: 3,
    total: 8,
  });
});

test("without all of its jobs a merge request has no counts, and says so where there is a pipeline", async () => {
  const some = jobs(["SUCCESS"]);
  const cases = [
    [{ headPipeline: null }, false],
    [{ headPipeline: { jobs: { count: 0, nodes: [] } } }, false],
    [{ headPipeline: { jobs: null } }, true],
    // More than were read.
    [
      { headPipeline: { jobs: { ...some.headPipeline.jobs, count: 101 } } },
      true,
    ],
    [{ headPipeline: { jobs: { count: 1, nodes: [null] } } }, true],
  ] as const;
  const found = await Promise.all(
    cases.map(async ([over]) => await readOne(mr(over)))
  );
  const plain = {
    id: "pull_request:12",
    state: { category: "open" },
    title: "Fix the till",
  };
  assert.deepEqual(
    found,
    cases.map(([, unread]) =>
      unread ? { ...plain, checks_unread: true } : plain
    )
  );
});

test("a long title is cut to one line of 300 characters", async () => {
  const found = await readOne(mr({ title: "é".repeat(400) }));
  assert.equal(found?.title, `${"é".repeat(299)}…`);
});

test("a project GitLab refuses leaves the others their answer, and with none the call fails", async () => {
  const refused = { body: { message: "429 Too Many Requests" }, status: 429 };
  const other = item("pull_request", "12", { id: "z", scope: "acme/sign" });
  const { run } = gitlabWith((sent) =>
    variablesOf(sent).project === "acme/shop" ? shows([mr()]) : refused
  );
  const both = await run(
    call(readLinkedItems, { items: [item("pull_request", "12"), other] })
  );
  assert.ok(both._tag === "Success");
  assert.deepEqual(
    both.success.items.map(({ id }) => id),
    ["pull_request:12"]
  );
  assert.deepEqual(both.success.unread, ["z"]);
  const none = await run(call(readLinkedItems, { items: [other] }));
  assert.ok(none._tag === "Failure");
  // An answer without data is none either.
  const empty = gitlabWith(() => ok({ errors: [{ message: "Too complex" }] }));
  const broken = await empty.run(
    call(readLinkedItems, { items: [item("pull_request", "12")] })
  );
  assert.ok(broken._tag === "Failure");
  assert.equal(broken.failure._tag, "UnexpectedAnswer");
});

const branch = { branch: "fix/till", host: "gitlab.com", scope: "acme/shop" };

const listed = (mrs: Fields[]) => ({
  ended: { nodes: mrs },
  open: { nodes: mrs.filter(({ state }) => state === "opened") },
});

/** GitLab with this project, and these merge requests in it and in its parent. */
const withMrs = (own: Fields[], parent?: Fields[]) => {
  const at = { ...project, path_with_namespace: "acme/shop" };
  const from = { path_with_namespace: "main/shop" };
  return gitlabWith((sent) => {
    if (sent.method === "GET") {
      assert.equal(sent.path, "/api/v4/projects/acme%2Fshop");
      return ok(
        parent === undefined ? at : { ...at, forked_from_project: from }
      );
    }
    return ok({
      data:
        parent === undefined
          ? { own: listed(own) }
          : { own: listed(own), parent: listed(parent) },
    });
  });
};

const numbered = (n: number) => ({
  iid: String(n),
  webUrl: `https://gitlab.com/acme/shop/-/merge_requests/${n}`,
});

test("a branch has its own merge requests, the open ones first and each once", async () => {
  const { run, sent } = withMrs(
    [mr({ ...numbered(9), state: "merged" }), mr(numbered(12))],
    [
      mr({
        ...numbered(3),
        state: "closed",
        webUrl: "https://gitlab.com/main/shop/-/merge_requests/3",
      }),
      // Another fork's branch of that name, and one whose fork is gone.
      mr({ ...numbered(4), sourceProject: { fullPath: "leo/shop" } }),
      mr({ ...numbered(5), sourceProject: null }),
    ]
  );
  const result = await run(call(findLinkedItems, branch));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map((each) => [
      each.url.split("/").at(-1),
      each.state.category,
      each.head,
    ]),
    [
      ["12", "open", "c0ffee"],
      ["9", "merged", "c0ffee"],
      ["3", "closed", "c0ffee"],
    ]
  );
  assert.deepEqual(variablesOf(sent[1]), {
    branch: ["fix/till"],
    fork: true,
    parent: "main/shop",
    project: "acme/shop",
  });
});

const many = (count: number) =>
  Array.from({ length: count }, (_, place) =>
    mr({ ...numbered(place + 1), state: "merged" })
  );

/** How many merge requests of the branch are answered, and whether there are more. */
const find = async (own: Fields[], hasNextPage = false) => {
  const at = { ...project, path_with_namespace: "acme/shop" };
  const { ended, open } = listed(own);
  const { run } = gitlabWith((sent) =>
    sent.method === "GET"
      ? ok(at)
      : ok({
          data: {
            own: { ended: { ...ended, pageInfo: { hasNextPage } }, open },
          },
        })
  );
  const found = await run(call(findLinkedItems, branch));
  assert.ok(found._tag === "Success");
  return [found.success.items.length, found.success.more];
};

test("a branch with more merge requests than are answered says so", async () => {
  assert.deepEqual(await find(many(5)), [5, undefined]);
  assert.deepEqual(await find(many(6)), [5, true]);
  // Those of other forks can fill GitLab's page, and one of this project stand on the next.
  assert.deepEqual(await find(many(1), true), [1, true]);
});

test("the default branch, another host and no branch's name have none, unasked", async () => {
  const cases = [
    [{ branch: "main" }, 1],
    [{ host: "github.com" }, 0],
    [{ branch: "a..b" }, 0],
    [{ scope: "42" }, 0],
  ] as const;
  await Promise.all(
    cases.map(async ([over, requests]) => {
      const { run, sent } = withMrs([mr()]);
      const result = await run(call(findLinkedItems, { ...branch, ...over }));
      assert.ok(result._tag === "Success");
      assert.deepEqual(result.success.items, []);
      assert.equal(sent.length, requests);
    })
  );
});

test("a project the account may not see fails the call", async () => {
  const { run } = gitlabWith(() => ({
    body: { message: "404 Project Not Found" },
    status: 404,
  }));
  const result = await run(call(findLinkedItems, branch));
  assert.ok(result._tag === "Failure");
  // Nor is one that GraphQL keeps back a branch without merge requests.
  const hidden = gitlabWith((sent) =>
    sent.method === "GET"
      ? ok({ ...project, path_with_namespace: "acme/shop" })
      : ok({ data: { own: null } })
  );
  const kept = await hidden.run(call(findLinkedItems, branch));
  assert.ok(kept._tag === "Failure");
});

const failed = (...path: (string | number)[]) => [{ message: "Timeout", path }];

test("a branch whose merge requests GitLab failed on is not one without any", async () => {
  const at = { ...project, path_with_namespace: "acme/shop" };
  const none = { ended: { nodes: [null] }, open: { nodes: [null] } };
  const cases = [
    [{ ended: null, open: null }, failed("own", "open")],
    // One of the list, and whose it is.
    [none, failed("own", "open", "nodes", 0, "title")],
    [
      listed([mr({ sourceProject: null })]),
      failed("own", "open", "nodes", 0, "sourceProject"),
    ],
    [listed([]), [{ message: "Timeout" }]],
  ] as const;
  await Promise.all(
    cases.map(async ([own, errors]) => {
      const { run } = gitlabWith(
        (sent) => {
          if (sent.method === "GET") {
            return ok(at);
          }
          return sent.account === "one"
            ? ok({ data: { own }, errors })
            : ok({ data: { own: listed([mr()]) } });
        },
        [accountAt("one", "gitlab.com"), accountAt("two", "gitlab.com")]
      );
      const found = await run(call(findLinkedItems, branch));
      assert.ok(found._tag === "Success");
      assert.equal(found.success.items.length, 1);
    })
  );
  // The project a fork is of: failed on, or not shown to the account.
  const fork = async (own: Fields[], errors: Schema.Json) => {
    const { run } = gitlabWith((sent) =>
      sent.method === "GET"
        ? ok({
            ...at,
            forked_from_project: { path_with_namespace: "main/shop" },
          })
        : ok({ data: { own: listed(own), parent: null }, errors })
    );
    return await run(call(findLinkedItems, branch));
  };
  const hidden = await fork([], failed("parent"));
  assert.ok(hidden._tag === "Failure");
  const known = await fork(
    [mr()],
    failed("own", "open", "nodes", 0, "headPipeline")
  );
  assert.ok(known._tag === "Success");
  assert.equal(known.success.items.length, 1);
});
