// The list behind a page: several GitLabs in one, what fails beside what is there, pages by time, and
// how few questions it takes.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { itemSources, listItems } from "../src/contracts.ts";
import type { ListInput } from "../src/contracts/items.ts";
import {
  as,
  data,
  issueNode,
  list,
  mrNode,
  nodes,
  pathsOf,
  person,
  questionOf,
  refusal,
  world,
} from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const mine = (
  author: readonly Fields[],
  review: readonly Fields[] = [],
  assignee: readonly Fields[] = []
) =>
  data({
    currentUser: {
      assignee: list(assignee),
      author: list(author),
      review: list(review),
    },
  });
const at = (second: number) =>
  `2026-12-02T10:00:${String(second).padStart(2, "0")}Z`;

const MINE = { kind: "pull_request" } satisfies ListInput;
const listed = async (
  { run }: ReturnType<typeof world>,
  input: ListInput = MINE
) => {
  const result = await run(call(listItems, input));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
const keysOf = (answer: {
  readonly items: readonly { readonly key: string }[];
}) => answer.items.map(({ key }) => key);

test("sources: every account with its GitLab, one that is signed out with its problem, and no request", async () => {
  const there = world(
    () => mine([]),
    [as("home", "gitlab.com"), as("work", "Git.example.com", "needs_sign_in")]
  );
  const result = await there.run(call(itemSources, {}));
  assert.ok(result._tag === "Success");
  const [home, work] = result.success.sources;
  assert.equal(home?.name, "GitLab");
  assert.equal(home?.me, "ada");
  assert.equal(home?.problem, undefined);
  assert.equal(work?.host, "git.example.com");
  assert.equal(work?.problem?.code, "not_signed_in");
  assert.match(work?.problem?.sign_in_url ?? "", /connect\/start/u);
  assert.deepEqual(there.sent, []);
});

test("what concerns the account is one question, and one found twice is there once", async () => {
  const wanted = mrNode(2, {
    reviewers: nodes({
      ...person("ada"),
      mergeRequestInteraction: { reviewState: "UNREVIEWED" },
    }),
    updatedAt: at(5),
  });
  const there = world(() =>
    mine([mrNode(1, { updatedAt: at(9) }), wanted], [wanted], [mrNode(3)])
  );
  const answer = await listed(there);
  assert.deepEqual(keysOf(answer), ["1", "2", "3"]);
  assert.equal(there.sent.length, 1);
  assert.deepEqual(answer.problems, []);
  const [first, second] = answer.items;
  assert.equal(second?.review?.wants_me, true);
  assert.equal(first?.id, "pull_request:gitlab.com/acme/shop#1");
  assert.equal(first?.label, "!1");
  assert.deepEqual(first?.merge, { name: "mergeable", state: "ready" });
  assert.deepEqual(first?.branch, {
    base: "main",
    head: "fix/till",
    head_sha: "c0ffee",
  });
  assert.equal(first?.private, true);
});

test("jobs: one allowed to fail passed, one that waits for a person has its own word", async () => {
  const jobs = ["SUCCESS", "FAILED", "MANUAL", "SKIPPED", "RUNNING"].map(
    (status) => ({ allowFailure: status === "FAILED", status })
  );
  const there = world(() =>
    mine([
      mrNode(1, {
        headPipeline: { jobs: { count: 5, nodes: jobs }, status: "RUNNING" },
      }),
      mrNode(2, {
        headPipeline: { jobs: { count: 101, nodes: jobs }, status: "RUNNING" },
      }),
    ])
  );
  const { items } = await listed(there);
  assert.deepEqual(items[0]?.checks, {
    failed: 0,
    passed: 2,
    running: 1,
    total: 3,
    waiting: 1,
  });
  assert.equal(items[1]?.checks, undefined);
});

test("while GitLab still works it out it is unknown, never a conflict", async () => {
  const states = [
    ["NEED_REBASE", "blocked"],
    ["CHECKING", "unknown"],
    ["UNCHECKED", "unknown"],
    ["CONFLICT", "conflict"],
    ["CI_STILL_RUNNING", "waiting"],
    ["CI_MUST_PASS", "blocked"],
    ["NOT_APPROVED", "blocked"],
  ] as const;
  const there = world(() =>
    mine(
      states.map(([detailedMergeStatus], index) =>
        mrNode(index + 1, {
          conflicts: detailedMergeStatus === "CHECKING",
          detailedMergeStatus,
          updatedAt: at(30 - index),
        })
      )
    )
  );
  const { items } = await listed(there);
  assert.deepEqual(
    items.map(({ merge }) => merge?.state),
    states.map(([, state]) => state)
  );
  assert.equal(items[0]?.waits_for, "behind");
  assert.equal(items[1]?.waits_for, null);
});

const twoHosts = [as("home", "gitlab.com"), as("work", "git.example.com")];

test("two GitLabs in one list: one that fails is a line, and the other's rows are there", async () => {
  const there = world(
    ({ account }) =>
      account === "work"
        ? { body: { message: "no" }, status: 502 }
        : mine([mrNode(1)]),
    twoHosts
  );
  const answer = await listed(there);
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.deepEqual(
    answer.problems.map(({ account, code }) => [account, code]),
    [["work", "unavailable"]]
  );
});

test("when all of it fails the answer says so, and is no failed call", async () => {
  const there = world(() => ({
    body: {},
    headers: { "retry-after": "40" },
    status: 429,
  }));
  const answer = await listed(there);
  assert.deepEqual(answer.items, []);
  assert.equal(answer.problems[0]?.code, "rate_limited");
  assert.notEqual(answer.problems[0]?.retry_at, undefined);
  // Until then nobody asks again, also not a person who presses for it.
  await listed(there, { fresh: true, kind: "pull_request" });
  assert.equal(there.sent.length, 1);
});

test("a project's path is told to no other GitLab, and one that could be on both to neither", async () => {
  const there = world(
    (sent) =>
      data({
        projects: nodes(
          ...pathsOf(sent).map((fullPath) => ({
            all: list([mrNode(1)]),
            fullPath,
          }))
        ),
      }),
    twoHosts
  );
  const answer = await listed(there, {
    kind: "pull_request",
    places: ["git.example.com/acme/shop", "acme/secret"],
  });
  assert.deepEqual(
    there.sent.map((sent) => [sent.account, questionOf(sent).variables.paths]),
    [["work", ["acme/shop"]]]
  );
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.deepEqual(
    answer.problems.map(({ code, place }) => [code, place]),
    [["invalid", "acme/secret"]]
  );
});

test("twenty projects are one question, and one that is not shown is named", async () => {
  const places = Array.from({ length: 20 }, (_, index) => `acme/p${index}`);
  const there = world(() =>
    data({
      projects: nodes(
        ...places.slice(1).map((fullPath, index) => ({
          all: list([
            mrNode(index + 1, {
              project: { fullPath },
              updatedAt: at(index),
            }),
          ]),
          fullPath,
        }))
      ),
    })
  );
  const answer = await listed(there, { kind: "pull_request", places });
  assert.equal(there.sent.length, 1);
  assert.equal(answer.items.length, 19);
  assert.deepEqual(
    answer.problems.map(({ account, code, place }) => [account, code, place]),
    [["home", "not_found", "acme/p0"]]
  );
});

test("two accounts on one GitLab: the second is asked only for what the first does not see", async () => {
  const there = world(
    ({ account }) =>
      data({
        projects: nodes(
          account === "home"
            ? { all: list([mrNode(1)]), fullPath: "acme/shop" }
            : { all: list([mrNode(2)]), fullPath: "acme/till" }
        ),
      }),
    [as("home", "gitlab.com"), as("second", "gitlab.com")]
  );
  const answer = await listed(there, {
    kind: "pull_request",
    places: ["acme/shop", "acme/till"],
  });
  assert.deepEqual(
    there.sent.map((sent) => questionOf(sent).variables.paths),
    [["acme/shop", "acme/till"], ["acme/till"]]
  );
  assert.deepEqual(answer.problems, []);
  assert.equal(answer.items.length, 2);
});

test("an older GitLab is asked again without the field it does not know, once", async () => {
  const { approvalsLeft: _, ...old } = mrNode(1);
  const there = world((sent) =>
    questionOf(sent).query.includes("approvalsLeft")
      ? refusal("Field 'approvalsLeft' doesn't exist on type 'MergeRequest'")
      : mine([old])
  );
  const answer = await listed(there);
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.equal(answer.items[0]?.review?.left, undefined);
  assert.equal(there.sent.length, 2);
  await listed(there, { kind: "pull_request", state: "closed" });
  assert.equal(there.sent.length, 3);
});

test("a row without a field is there without it, and one that is no row is counted", async () => {
  const { author: _, labels: __, userNotesCount: ___, ...bare } = mrNode(1);
  const there = world(() => mine([bare, { iid: "2" }]));
  const answer = await listed(there);
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.equal(answer.items[0]?.author, undefined);
  assert.equal(answer.items[0]?.comments, undefined);
  assert.match(answer.problems[0]?.message ?? "", /^1 more/u);
});

test("a question GitLab finds too costly is asked list by list, then without the jobs", async () => {
  const there = world((sent) => {
    const { query } = questionOf(sent);
    if (query.includes("headPipeline")) {
      return refusal(
        "Query has complexity of 312, which exceeds max complexity of 250"
      );
    }
    const name =
      /(?<name>author|assignee|review): /u.exec(query)?.groups?.name ?? "";
    return data({
      currentUser: { [name]: list([mrNode(name.length)]) },
    });
  });
  const answer = await listed(there);
  assert.deepEqual(keysOf(answer).toSorted(), ["6", "8"]);
  const before = there.sent.length;
  await listed(there, { kind: "pull_request", state: "all" });
  assert.equal(there.sent.length - before, 3);
});

test("the next page begins at the last one's time, and gives no row twice and misses none", async () => {
  // Three of one second, cut by the end of the page.
  const all = [
    mrNode(1, { updatedAt: at(9) }),
    mrNode(2, { updatedAt: at(5) }),
    mrNode(3, { updatedAt: at(5) }),
    mrNode(4, { updatedAt: at(5) }),
    mrNode(5, { updatedAt: at(1) }),
  ];
  const there = world((sent) => {
    const { first, updatedBefore = "2027-01-01" } = Schema.decodeUnknownSync(
      Schema.Struct({
        first: Schema.Int,
        updatedBefore: Schema.optionalKey(Schema.String),
      })
    )(questionOf(sent).variables);
    const until = Date.parse(updatedBefore);
    const left = all.filter(({ updatedAt }) => Date.parse(updatedAt) <= until);
    return data({
      projects: nodes({
        all: list(left.slice(0, first), left.length > first),
        fullPath: "acme/shop",
      }),
    });
  });
  const input = {
    kind: "pull_request",
    limit: 2,
    places: ["acme/shop"],
  } as const;
  const one = await listed(there, input);
  // Somebody pushes to the one that would come next, and opens another.
  all.splice(2, 1);
  all.unshift(
    mrNode(6, { updatedAt: at(30) }),
    mrNode(3, { updatedAt: at(20) })
  );
  const two = await listed(there, { ...input, cursor: one.next ?? "" });
  assert.deepEqual(
    [keysOf(one), keysOf(two)],
    [
      ["1", "2"],
      ["4", "5"],
    ]
  );
  assert.equal(two.next, undefined);
  const other = await there.run(
    call(listItems, { ...input, cursor: one.next ?? "", state: "all" })
  );
  assert.ok(other._tag === "Failure");
  assert.match(String(other.failure), /invalid: /u);
});

test("a list ends where one of its parts has more than it gave", async () => {
  const there = world(() =>
    data({
      currentUser: {
        assignee: list([]),
        author: list([
          mrNode(1, { updatedAt: at(9) }),
          mrNode(2, { updatedAt: at(1) }),
        ]),
        review: list([mrNode(3, { updatedAt: at(5) })], true),
      },
    })
  );
  const answer = await listed(there);
  // What the third has more of may belong before 2.
  assert.deepEqual(keysOf(answer), ["1", "3"]);
  assert.notEqual(answer.next, undefined);
});

test("five windows ask one question, and the last answer stands with its age when GitLab fails", async () => {
  let fails = false;
  const there = world(() =>
    fails ? { body: {}, status: 503 } : mine([mrNode(1)])
  );
  await Promise.all(Array.from({ length: 5 }, async () => await listed(there)));
  assert.equal(there.sent.length, 1);
  fails = true;
  const answer = await listed(there, { fresh: true, kind: "pull_request" });
  assert.equal(there.sent.length, 2);
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.equal(answer.late?.problem.code, "unavailable");
});

test("somebody who is signed out or shut out gets no older answer", async () => {
  let status = 200;
  const there = world(() =>
    status === 200 ? mine([mrNode(1)]) : { body: {}, status }
  );
  await listed(there);
  status = 403;
  const answer = await listed(there, { fresh: true, kind: "pull_request" });
  assert.deepEqual(answer.items, []);
  assert.equal(answer.late, undefined);
  assert.equal(answer.problems[0]?.code, "forbidden");
});

test("the last tenth of the limit is left to what a person does", async () => {
  const resets = Math.floor(Date.now() / 1000) + 40;
  const there = world(() => ({
    ...mine([mrNode(1)]),
    headers: {
      "ratelimit-observed": "1900",
      "ratelimit-remaining": "100",
      "ratelimit-reset": String(resets),
    },
  }));
  await listed(there);
  const answer = await listed(there, { fresh: true, kind: "pull_request" });
  assert.equal(there.sent.length, 1);
  assert.deepEqual(keysOf(answer), ["1"]);
  assert.equal(
    answer.late?.problem.retry_at,
    new Date(resets * 1000).toISOString()
  );
});

test("filters go to GitLab, and what it can't be asked is said, with no rows that do not fit", async () => {
  const there = world(() =>
    data({ projects: nodes({ all: list([]), fullPath: "acme/shop" }) })
  );
  await listed(there, {
    filters: {
      author: "bob",
      draft: false,
      labels: ["bug"],
      not_labels: ["old"],
    },
    kind: "pull_request",
    places: ["acme/shop"],
    search: "!12",
    sort: "oldest",
  });
  assert.deepEqual(questionOf(there.sent[0]).variables, {
    authorUsername: "bob",
    draft: false,
    first: 50,
    iids: ["12"],
    labels: ["bug"],
    not: { labels: ["old"] },
    paths: ["acme/shop"],
    sort: "CREATED_ASC",
    state: "opened",
  });
  const answer = await listed(there, {
    filters: { checks: "failed", review: "waiting" },
    kind: "pull_request",
  });
  assert.deepEqual(answer.unsupported, ["checks", "review"]);
  assert.equal(there.sent.length, 1);
});

test("words are searched for, and are never part of the query's text", async () => {
  const there = world(() => mine([]));
  await listed(there, { kind: "pull_request", search: 'till") { id }' });
  const { query, variables } = questionOf(there.sent[0]);
  assert.equal(variables.search, 'till") { id }');
  assert.equal(variables.iids, undefined);
  assert.ok(!query.includes("till"));
});

test("issues: opened by the account and assigned to it, without those of a group", async () => {
  const there = world(() =>
    data({
      assignee: list([issueNode(7, { confidential: true, updatedAt: at(3) })]),
      author: list([
        issueNode(8, { dueDate: "2026-12-31", milestone: { title: "v2" } }),
        issueNode(9, { webUrl: "https://gitlab.com/groups/acme/-/epics/9" }),
      ]),
    })
  );
  const { items } = await listed(there, { kind: "issue" });
  assert.deepEqual(
    items.map(({ id }) => id),
    ["issue:gitlab.com/acme/shop#7", "issue:gitlab.com/acme/shop#8"]
  );
  assert.equal(items[0]?.label, "#7");
  assert.equal(items[0]?.waits_for, null);
  assert.equal(items[0]?.private, true);
  assert.deepEqual(items[1]?.fields, [
    { name: "Milestone", value: "v2" },
    { name: "Due", value: "2026-12-31" },
  ]);
  assert.equal(there.sent.length, 1);
  assert.equal(
    questionOf(there.sent[0]).variables.author_authorUsername,
    "ada"
  );
});
