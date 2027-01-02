// What of an item is missing, kept back or not what it seems: said each time, and never read as "there is
// nothing". And what each part of a read costs.
import assert from "node:assert/strict";

import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { readItem } from "../src/contracts.ts";
import { mergeRequest, ok, project } from "./fixtures.ts";
import {
  data,
  issueNode,
  mrNode,
  nodes,
  person,
  questionOf,
  refusal,
  world,
} from "./items-world.ts";
import type { Fields } from "./items-world.ts";

const HEAD = "c".repeat(40);
const ID = "pull_request:gitlab.com/acme/shop#12";
const shop = { ...project, namespace: { kind: "group" } };

const note = (id: number, over: Fields = {}) => ({
  author: person("bob"),
  body: `Comment ${id}`,
  createdAt: "2026-12-02T10:00:00Z",
  id: `gid://gitlab/Note/${id}`,
  internal: false,
  system: false,
  ...over,
});
const thread = (all: readonly Fields[], over: Fields = {}) => ({
  id: "gid://gitlab/Discussion/a1",
  notes: { nodes: all, pageInfo: { hasNextPage: false } },
  resolvable: true,
  resolved: false,
  ...over,
});
const detail = (over: Fields = {}) =>
  mrNode(12, {
    diffHeadSha: HEAD,
    title: mergeRequest.title,
    userPermissions: { canMerge: true, createNote: true },
    ...over,
  });
const talkOf = (...all: Fields[]) =>
  data({
    project: { item: { discussions: { nodes: all, pageInfo: {} } } },
  });

type Answered = Answer | ConnectFailure | undefined;
interface There {
  readonly mr?: Fields;
  /** In place of the usual answers. */
  readonly rest?: (sent: Sent) => Answered;
  readonly talk?: (sent: Sent) => Answer;
}
const gitlab = ({ mr = detail(), rest, talk = () => talkOf() }: There) =>
  world((sent) => {
    const own = rest?.(sent);
    if (own !== undefined) {
      return own;
    }
    if (sent.path === "/api/graphql") {
      return questionOf(sent).query.includes("discussions(")
        ? talk(sent)
        : data({ project: { mergeRequest: mr } });
    }
    if (sent.path.endsWith("/approvals")) {
      return ok({ approved_by: [] });
    }
    if (sent.path.endsWith("/merge_requests/12")) {
      return ok({ ...mergeRequest, sha: HEAD });
    }
    return sent.path.endsWith("/projects/acme%2Fshop") ? ok(shop) : ok([]);
  });
const readAs = async (there: There, before?: string) => {
  const made = gitlab(there);
  const result = await made.run(
    call(readItem, { id: ID, ...(before !== undefined && { before }) })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { ...made, whole: result.success };
};

test("a comment only members see is hidden, in an answer too, also where GitLab has the older name for it", async () => {
  const secret = [note(1, { internal: true }), note(2, { internal: true })];
  const { whole } = await readAs({ talk: () => talkOf(thread(secret)) });
  const [entry] = whole.talk;
  assert.equal(entry?.hidden, "internal");
  assert.equal(entry.name, undefined);
  assert.equal(entry.replies?.[0]?.hidden, "internal");
  const old = await readAs({
    talk: (sent) =>
      questionOf(sent).query.includes("internal: confidential")
        ? talkOf(thread(secret))
        : refusal("Field 'internal' doesn't exist on type 'Note'"),
  });
  assert.equal(old.whole.talk[0]?.hidden, "internal");
});

const long = (count?: number) =>
  thread([note(1), note(2)], {
    notes: {
      ...(count !== undefined && { count }),
      nodes: [note(1), note(2)],
      pageInfo: { hasNextPage: true },
    },
  });

test("a thread longer than what was read says how much is missing, or that something is", async () => {
  const counted = await readAs({ talk: () => talkOf(long(63)) });
  assert.equal(counted.whole.talk[0]?.more, 61);
  assert.deepEqual(counted.whole.unread, []);
  const uncounted = await readAs({ talk: () => talkOf(long()) });
  assert.equal(uncounted.whole.talk[0]?.more, undefined);
  assert.deepEqual(uncounted.whole.unread, ["threads"]);
});

test("a conversation GitLab fails on is missing, not empty, and takes nothing else with it", async () => {
  const failed: Answer[] = [
    ok({
      data: { project: { item: null } },
      errors: [{ message: "Timeout", path: ["project", "item"] }],
    }),
    { body: {}, status: 500 },
  ];
  await Promise.all(
    failed.map(async (answer) => {
      const { whole } = await readAs({ talk: () => answer });
      assert.deepEqual(whole.unread, ["comments"]);
      assert.deepEqual(whole.talk, []);
      assert.equal(whole.item.key, "12");
    })
  );
});

test("a conversation GitLab failed on in part is shown as far as it came, and said to be missing some", async () => {
  const { whole } = await readAs({
    talk: () =>
      ok({
        data: {
          project: {
            item: { discussions: { nodes: [thread([note(1)])], pageInfo: {} } },
          },
        },
        errors: [{ message: "Timeout", path: ["project", "item"] }],
      }),
  });
  assert.equal(whole.talk.length, 1);
  assert.deepEqual(whole.unread, ["comments"]);
});

const failedAt = (...rest: (number | string)[]) => ({
  message: "Timeout",
  path: ["project", "mergeRequest", ...rest],
});

test("a part GitLab fails on within its answer is named, once", async () => {
  const { whole } = await readAs({
    rest: (sent) =>
      sent.path === "/api/graphql" &&
      !questionOf(sent).query.includes("discussions(")
        ? ok({
            data: { project: { mergeRequest: detail() } },
            errors: [
              failedAt("named", "jobs"),
              failedAt("headPipeline"),
              failedAt("approvalState", "rules", 0),
            ],
          })
        : undefined,
  });
  assert.deepEqual(whole.unread, ["checks", "approvals"]);
});

const isItem = (sent: Sent) =>
  sent.path === "/api/graphql" &&
  !questionOf(sent).query.includes("discussions(");

test("an item GitLab fails on is not gone: the last answer stands, also when it fails again", async () => {
  let answer: Answer | undefined;
  const there = gitlab({ rest: (sent) => (isItem(sent) ? answer : undefined) });
  const read = async () => {
    const result = await there.run(call(readItem, { fresh: true, id: ID }));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success;
  };
  await read();
  answer = ok({
    data: { project: { mergeRequest: null } },
    errors: [failedAt()],
  });
  const first = await read();
  assert.deepEqual(
    [first.item.key, first.late?.problem.code],
    ["12", "unavailable"]
  );
  answer = { body: {}, status: 503 };
  const second = await read();
  assert.equal(second.late?.problem.code, "unavailable");
});

const readFailing = async (id: string, name: string, over: Fields = {}) => {
  const [kind, node] = id.startsWith("issue")
    ? (["issue", issueNode(7, over)] as const)
    : (["mergeRequest", detail(over)] as const);
  const { run } = gitlab({
    rest: (sent) =>
      isItem(sent)
        ? ok({
            data: { project: { [kind]: { ...node, [name]: null } } },
            errors: [{ message: "Timeout", path: ["project", kind, name] }],
          })
        : undefined,
  });
  const result = await run(call(readItem, { id }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
const MAY = { createNote: true, updateIssue: true, updateMergeRequest: true };
const ISSUE = "issue:gitlab.com/acme/shop#7";

test.each([ID, ISSUE])(
  "a text GitLab failed on is said to be missing in %s, and is not offered as an empty one to change",
  async (id) => {
    const whole = await readFailing(id, "description", {
      userPermissions: MAY,
    });
    assert.deepEqual(whole.unread, ["description"]);
    const edits = whole.can.filter(({ action }) => action === "edit");
    assert.deepEqual(
      edits.flatMap(({ needs = [] }) => needs.map(({ field }) => field)),
      ["title"]
    );
  }
);

test("labels GitLab failed on are no missing labels, on an issue too; a failure without a place is the item's", async () => {
  const issue = await readFailing(ISSUE, "labels");
  assert.deepEqual(issue.unread, ["labels"]);
  const { whole } = await readAs({
    rest: (sent) =>
      isItem(sent)
        ? ok({
            data: { project: { mergeRequest: detail() } },
            errors: [{ message: "Timeout" }],
          })
        : undefined,
  });
  assert.deepEqual(whole.unread, ["item"]);
});

test("without the project nothing is offered, and the item says why", async () => {
  const { whole } = await readAs({
    rest: ({ path }) =>
      path.endsWith("/projects/acme%2Fshop")
        ? { body: {}, status: 500 }
        : undefined,
  });
  assert.deepEqual(whole.can, []);
  assert.deepEqual(
    whole.problems.map(({ code, place }) => [code, place]),
    [["unavailable", "acme/shop"]]
  );
  assert.equal(whole.body.base_url, undefined);
  assert.equal(whole.body.uploads_url, "https://gitlab.com/acme/shop");
});

const offered = async (over: Fields) => {
  const { whole } = await readAs({
    rest: ({ path }) =>
      path.endsWith("/merge_requests/12")
        ? ok({ ...mergeRequest, sha: HEAD, ...over })
        : undefined,
  });
  return whole.can.find(({ action }) => action === "merge");
};

test("another target, or title, by the second look: no merge is offered for what nobody read", async () => {
  const same = await offered({});
  assert.equal(same?.input.into, "main");
  const moved = await offered({ target_branch: "release" });
  assert.deepEqual(moved?.input, {});
  assert.match(moved?.blocked?.why ?? "", /Read it again/u);
  const renamed = await offered({ title: "Another" });
  assert.deepEqual(renamed?.input, {});
});

const saysAlso = async (builds_access_level: string) => {
  const { whole } = await readAs({
    rest: ({ path }) =>
      path.endsWith("/projects/acme%2Fshop")
        ? ok({ ...shop, builds_access_level })
        : undefined,
  });
  return whole.can.find(({ action }) => action === "merge")?.also;
};

test("a merge says that it can start a pipeline, unless CI/CD is off", async () => {
  const [runs] = (await saysAlso("enabled")) ?? [];
  assert.match(runs ?? "", /^Can start a pipeline, which may deploy/u);
  // Whatever else listens to the project may still deploy it.
  const [quiet] = (await saysAlso("disabled")) ?? [];
  assert.equal(quiet, "Another service may deploy what is merged");
});

test("an issue of another tracker is passed over, and GitLab's own are there", async () => {
  const { whole } = await readAs({
    rest: ({ path }) =>
      path.endsWith("/closes_issues")
        ? ok([
            { id: "SHOP-7", title: "Slow" },
            {
              iid: 7,
              state: "opened",
              title: "Slow",
              web_url: "https://gitlab.com/acme/shop/-/issues/7",
            },
          ])
        : undefined,
  });
  assert.deepEqual(
    whole.ties?.map(({ item }) => item.label),
    ["#7"]
  );
  assert.deepEqual(whole.unread, []);
});

const offers = async (over: Fields, mr: Fields = {}) => {
  const { whole } = await readAs({
    mr: detail(mr),
    talk: () => talkOf(thread([note(1)], over)),
  });
  return whole.talk[0]?.can?.map(({ action }) => action);
};

test("resolving is offered to whom GitLab lets, or to who may change it where GitLab doesn't say", async () => {
  const other = { author: person("eve") };
  assert.deepEqual(
    await offers({ userPermissions: { resolveNote: true } }, other),
    ["comment", "resolve"]
  );
  assert.deepEqual(await offers({ userPermissions: { resolveNote: false } }), [
    "comment",
  ]);
  assert.deepEqual(await offers({}, other), ["comment"]);
  assert.deepEqual(await offers({}), ["comment", "resolve"]);
});

test("a thread is named by whole characters", async () => {
  const body = `${"a".repeat(199)}😀 and more`;
  const { whole } = await readAs({
    talk: () => talkOf(thread([note(1, { body })])),
  });
  const beginning = whole.talk[0]?.can?.[0]?.input.thread_starts_with;
  assert.equal(beginning, `${"a".repeat(199)}😀`);
});

const jobs = (count: number, over: Fields = {}) => ({
  id: "gid://gitlab/Ci::Pipeline/900",
  jobs: {
    count,
    nodes: Array.from({ length: Math.min(count, 100) }, (_, index) => ({
      allowFailure: false,
      id: `gid://gitlab/Ci::Build/${index}`,
      name: `job ${index}`,
      status: "SUCCESS",
    })),
  },
  ref: "fix/till",
  sha: HEAD,
  status: "SUCCESS",
  ...over,
});
const withPipeline = (pipeline: Fields) => ({
  mr: detail({ headPipeline: pipeline, named: pipeline }),
});

test("of more than a hundred jobs the first are there, and that there are more is said", async () => {
  const { whole } = await readAs(withPipeline(jobs(101)));
  assert.equal(whole.checks?.length, 100);
  assert.deepEqual(whole.unread, ["checks"]);
  assert.equal(whole.item.checks, undefined);
});

test("the pipeline of the commit before says nothing of the head; one of the result does", async () => {
  const before = await readAs(withPipeline(jobs(1, { sha: "0ld" })));
  assert.equal(before.whole.checks, undefined);
  assert.equal(before.whole.item.checks, undefined);
  const result = await readAs(
    withPipeline(jobs(1, { ref: "refs/merge-requests/12/merge", sha: "5ade" }))
  );
  assert.equal(result.whole.checks?.length, 1);
  assert.equal(result.whole.item.checks?.passed, 1);
});

test("approvals go by GitLab's rules where it has some", async () => {
  const { whole } = await readAs({
    mr: detail({
      approvalState: {
        rules: [
          {
            approvalsRequired: 2,
            approvedBy: nodes(person("eve")),
            name: "Legal",
          },
          { approvalsRequired: 1, approvedBy: nodes(), name: "Code owners" },
        ],
      },
    }),
  });
  assert.deepEqual(
    whole.approvals?.map(({ by, name, needed }) => [name, needed, by.length]),
    [
      ["Legal", 2, 1],
      ["Code owners", 1, 0],
    ]
  );
});

const COSTLY = refusal("Query has complexity of 400");

test("an item too costly to read whole comes without its jobs and rules, and says so", async () => {
  const { whole } = await readAs({
    rest: (sent) =>
      sent.path === "/api/graphql" &&
      questionOf(sent).query.includes("approvalState")
        ? COSTLY
        : undefined,
  });
  assert.deepEqual(whole.unread, ["checks", "approvals"]);
});

test("a conversation too costly at once is asked in smaller parts, from then on", async () => {
  const there: There = {
    talk: (sent) => {
      const { variables } = questionOf(sent);
      return variables.count === 40 ? COSTLY : talkOf(thread([note(1)]));
    },
  };
  const { run, sent, whole } = await readAs(there);
  assert.equal(whole.talk.length, 1);
  await run(call(readItem, { before: "older", id: ID }));
  const counts = sent.flatMap((one) => {
    const isTalk =
      one.path === "/api/graphql" &&
      questionOf(one).query.includes("discussions(");
    return isTalk ? [questionOf(one).variables.count] : [];
  });
  assert.deepEqual(counts, [40, 20, 20]);
});

test("an earlier part of the conversation is one request", async () => {
  const { run, sent } = await readAs({});
  const before = sent.length;
  await run(call(readItem, { before: "older", id: ID }));
  assert.equal(sent.length - before, 1);
});

test("a picture without a host is left out: a page would look for it on its own", async () => {
  const { whole } = await readAs({
    mr: detail({
      author: { ...person("bob"), avatarUrl: "/uploads/bob.png" },
      reviewers: nodes(person("eve")),
    }),
  });
  assert.equal(whole.item.author?.avatar_url, undefined);
  assert.equal(
    whole.reviewers?.[0]?.who.avatar_url,
    "https://gitlab.com/eve.png"
  );
});
