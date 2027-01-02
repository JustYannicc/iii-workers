// The functions that run without asking: only in a private project of the person's own namespace,
// and only when nothing GitLab says, or leaves out, may concern somebody else. Else nothing is
// written, and the refusal names the function that asks. Where nothing can start is in
// no-pipeline.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { refusedWith } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { describe, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { afterComment } from "../src/held.ts";
import {
  commit,
  discussion,
  gitlab,
  headOf,
  issue,
  mergeRequest,
  ok,
  user,
  versionOf,
} from "./fixtures.ts";
import {
  NAMED,
  P,
  all,
  answering,
  approveMr,
  asksInstead,
  at,
  closeIssue,
  commentIssue,
  commentMr,
  commitFiles,
  createBranch,
  createIssue,
  createMr,
  editIssue,
  editIssueComment,
  editMr,
  isLook,
  mine,
  refusal,
  replyMr,
  reviewMr,
  runs,
  says,
  somebody,
  there,
  endless,
  HEAD,
} from "./own-world.ts";
import type { Answers, Fields, Open, Partly } from "./own-world.ts";

test("the table holds every function that has one beside it that asks", () => {
  const isNamed = Schema.is(Schema.Struct({ id: Schema.String }));
  const ids = Object.values(contracts).flatMap((one) =>
    isNamed(one) ? [one.id] : []
  );
  assert.deepEqual(
    all.map(({ id }) => `${id}-any`).toSorted(),
    ids.filter((id) => id.endsWith("-any")).toSorted()
  );
});

describe.each(all)("$id", (one) => {
  test("runs without asking in a private project of the person's own", async () => {
    await runs(one);
  });

  test.each<[string, Partly]>([
    ["a public project", { ...mine, visibility: "public" }],
    ["an internal project", { ...mine, visibility: "internal" }],
    ["a visibility left out", { ...mine, visibility: undefined }],
    ["a group's project", { ...mine, namespace: { id: 9, kind: "group" } }],
    ["a namespace left out", { ...mine, namespace: undefined }],
    ["somebody else's under that path", { ...mine, owner: somebody }],
    ["an owner left out", { ...mine, owner: undefined }],
    ["a fork", { ...mine, forked_from_project: { id: 9 } }],
    [
      "a fork of what GitLab withholds",
      { ...mine, mr_default_target_self: true },
    ],
  ])("refuses %s", async (_, place) => {
    await asksInstead(one, { [NAMED]: says(place) });
  });
});

test("who is in the project is read again for every call", async () => {
  let members = [user];
  const { run } = gitlab((sent) =>
    answering({ [`${P}/members/all`]: ok(members) }, issue)(sent)
  );
  const ask = call(contracts.createIssue, {
    ...at,
    description: "It stops.",
    title: "x",
  });
  const first = await run(ask);
  members = [user, { ...user, id: 8 }];
  const second = await run(ask);
  assert.deepEqual([first._tag, second._tag], ["Success", "Failure"]);
});

describe.each(all)("$id, where others may read it", (one) => {
  test.each<[string, Answers]>([
    ["another member", { [`${P}/members/all`]: ok([user, somebody]) }],
    ["members without the person", { [`${P}/members/all`]: ok([]) }],
    ["members withheld", { [`${P}/members/all`]: refusal(403) }],
    ["members without an id", { [`${P}/members/all`]: ok([{ name: "Ada" }]) }],
    ["members without an end", { [`${P}/members/all`]: endless(user) }],
    ...["hooks", "integrations", "invitations", "remote_mirrors"].flatMap(
      (list): [string, Answers][] => [
        [`something among its ${list}`, { [`${P}/${list}`]: ok([{ id: 1 }]) }],
        [`its ${list} withheld`, { [`${P}/${list}`]: refusal(403) }],
      ]
    ),
    [
      "an invited group",
      { [NAMED]: says({ ...mine, shared_with_groups: [{ group_id: 4 }] }) },
    ],
    [
      "invited groups left out",
      { [NAMED]: says({ ...mine, shared_with_groups: undefined }) },
    ],
  ])("refuses with %s", async (_, answers) => {
    await asksInstead(one, answers);
  });
});

test.each([editIssue, closeIssue, commentIssue, editIssueComment])(
  "$id refuses an issue somebody else opened, by mail for one",
  async (one) => {
    await Promise.all(
      [somebody, undefined].map(async (author) => {
        await asksInstead(one, {
          [`${P}/issues/3`]: says({ ...issue, author }),
        });
      })
    );
  }
);

test("an issue without a description asks, since GitLab puts in the project's template", async () => {
  await Promise.all(
    ["", " \n", "\u0085\u00A0"].map(async (description) => {
      await asksInstead(createIssue, {}, { description });
    })
  );
  const { refused } = await createIssue.run({}, { description: "" });
  assert.match(refused?.reason ?? "", /it gets the project's template/u);
  const worker = gitlab(answering({}, issue));
  const result = await worker.run(
    call(contracts.createIssue, { ...at, title: "x" })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 403);
  assert.ok(worker.sent.every(isLook));
});

describe("a name in a call", () => {
  test.each<[string, Open, Fields]>([
    ["title of createIssue", createIssue, { title: "For @grace" }],
    ["description of createIssue", createIssue, { description: "cc @grace" }],
    ["assignee of createIssue", createIssue, { assignees: ["ada", "grace"] }],
    ["title of editIssue", editIssue, { title: "For @grace" }],
    ["description of editIssue", editIssue, { description: "cc @team/ops" }],
    ["assignee of editIssue", editIssue, { assignees: ["grace"] }],
    ["comment of closeIssue", closeIssue, { comment: "Thanks @grace" }],
    ["comment of commentIssue", commentIssue, { body: "Thanks &#64;grace" }],
    ["letter by its number", createMr, { description: "cc @&#103;race" }],
    ["number without its end", createIssue, { description: "&#x40grace" }],
    ["@ by its name", commentMr, { body: "&commatgrace" }],
    ["emphasis before it", createMr, { description: "_cc_@grace" }],
    ["address of a link", commentMr, { body: "[hi](%40grace)" }],
    ["% by its name", commentMr, { body: "[hi](&percnt;40grace)" }],
    ["address in HTML", commentIssue, { body: '<a href="%40grace">hi</a>' }],
    ["letter in an address", createIssue, { description: "[x](/%67race)" }],
    ["title of createMr", createMr, { title: "For @grace" }],
    ["description of createMr", createMr, { description: "cc @all" }],
    ["assignee of createMr", createMr, { assignees: ["grace"] }],
    ["reviewer of createMr", createMr, { reviewers: ["grace"] }],
    ["title of editMr", editMr, { title: "For @grace" }],
    ["description of editMr", editMr, { description: "cc @grace" }],
    ["assignee of editMr", editMr, { assignees: ["grace"] }],
    ["reviewer of editMr", editMr, { reviewers: ["grace"] }],
    ["comment of commentMr", commentMr, { body: "Thanks @grace" }],
    ["answer of replyMr", replyMr, { body: "Thanks @grace" }],
    ["text of reviewMr", reviewMr, { body: "Thanks @grace" }],
    [
      "comment of reviewMr",
      reviewMr,
      {
        comments: [
          { body: "Fine", on: { head_sha: HEAD, new_line: 1, path: "a" } },
          { body: "cc @grace", on: { head_sha: HEAD, new_line: 2, path: "a" } },
        ],
      },
    ],
    ["message of commitFiles", commitFiles, { message: "Fix, thanks @grace" }],
  ])("as %s asks", async (_, one, other) => {
    await asksInstead(one, {}, other);
  });
});

test("the refusal says what to change in the text", async () => {
  const { refused } = await commentMr.run({}, { body: "See /a%20page" });
  assert.match(
    refused?.reason ?? "",
    /an @, a character written as its number or name, or a % and two characters, as in a link's %20/u
  );
});

test("a comment on a line whose diff is gone fails as the one that asks does", async () => {
  const worker = gitlab(
    answering(
      { [`${P}/merge_requests/12/versions`]: ok([versionOf(2)]) },
      discussion
    )
  );
  const comment = { ...at, body: "Seen.", iid: 12, line: 41, path: "src/a.ts" };
  const title_now = mergeRequest.title;
  const result = await worker.run(
    call(contracts.commentMr, { ...comment, sha: headOf(1), title_now })
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof contracts.LineNotPlaced);
  assert.ok(worker.sent.every(isLook));
});

/** A commit of a file of no matter, and of this one. */
const file = (file_path: string, more: Fields = {}) => ({
  actions: [
    { action: "update", content: "x", file_path: "README.md" },
    { action: "update", content: "x", file_path, ...more },
  ],
});
/** The project with this as the file its settings name for its pipelines, or with none said. */
const named = (ci_config_path?: string) => ({
  // With CI/CD off, so nothing else of it asks.
  [NAMED]: says({ ...mine, builds_access_level: "disabled", ci_config_path }),
});

describe("a file that says what a pipeline runs", () => {
  test.each([
    [".gitlab-ci.yml"],
    ["/.gitlab-ci.yml"],
    [".gitlab-ci.yml/"],
    ["ci/build.YAML"],
    [".gitlab-ci.yml/x"],
    ["/a.yaml//b/c"],
  ])("a commit to %s asks", async (path) => {
    await asksInstead(commitFiles, {}, file(path));
  });

  test.each([
    ["100644 x"],
    [".gitlab-ci.yo100755 x"],
    ["a/120000 b/c"],
    ["40000 x"],
    ["160000 x"],
  ])("neither function takes the name %s, wherever it stands", async (path) => {
    const kinds: readonly Fields[] = [
      { action: "create", content: "x", file_path: path },
      { action: "update", content: "x", file_path: path },
      { action: "delete", file_path: path },
      { action: "chmod", executable: true, file_path: path },
      { action: "move", file_path: path, previous_path: "a" },
      { action: "move", file_path: "a", previous_path: path },
    ];
    const { commitFilesAny, describeCommitFilesAny } = contracts;
    await Promise.all(
      kinds.map(async (action) => {
        const actions = [{ action: "delete", file_path: "b" }, action];
        const refused = await commitFiles.wrong({ actions });
        assert.deepEqual(refused, { failed: true, sent: 0 });
        const input = { ...at, actions, branch: "fix/thing", message: "Fix" };
        assert.ok(!Schema.is(commitFilesAny.input)(input));
        const read = Schema.decodeUnknownSync(
          describeCommitFilesAny.json.input
        );
        const line = describeCommitFilesAny.line(
          read({ arguments: input }).arguments
        );
        assert.match(
          line,
          /^This will be refused: a name in file_path or previous_path looks like/u
        );
      })
    );
  });

  test("a name with the number of a mode alone, or like a YAML file's, does not", async () => {
    await runs(commitFiles, {}, file("a.ymlx/100644.txt"));
    await runs(commitFiles, {}, file("Top 100644/40 000 x"));
  });

  test("no path takes a control character, by which Git ends a name", async () => {
    for (const path of ["a\0b", "a\nb", "a\u009Fb"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other says which one it was.
      assert.deepEqual(await commitFiles.wrong(file(path)), {
        failed: true,
        sent: 0,
      });
    }
  });

  test("so does one that moves such a file away", async () => {
    await asksInstead(
      commitFiles,
      {},
      file("old.txt", { action: "move", previous_path: "ci/build.yml" })
    );
    await asksInstead(
      commitFiles,
      named("ci/main"),
      file("old.txt", { action: "move", previous_path: "/ci/main" })
    );
    await asksInstead(
      commitFiles,
      {},
      file("old.txt", { action: "move", previous_path: "a.yml/b/c" })
    );
  });

  test("and one to the file the project names for it, or when GitLab names none", async () => {
    await Promise.all(
      ["/ci//main", "./ci/main", "ci/main@ada/engine", undefined].map(
        async (path) => {
          await asksInstead(commitFiles, named(path), file("ci/main"));
        }
      )
    );
    await asksInstead(commitFiles, named("ci/main"), file("ci/main/x"));
    await runs(commitFiles, named("ci/main"), file("ci/mainly/x"));
    await runs(commitFiles, named(""), file("ci/main"));
    await asksInstead(commitFiles, named("ci/m@in"), file("ci/m@in"));
  });
});

describe("a commit of many files", () => {
  // More than a person can be shown, and what looks like a credential: nobody has to read this one.
  const many = Array.from({ length: 1000 }, (_, place) => ({
    action: "update" as const,
    content: `const token = createToken(user); ${"x".repeat(100)}`,
    file_path: `src/folder/${place}.ts`,
  }));

  test("runs, though the one that asks would refuse it", async () => {
    const { commitFiles: plain, commitFilesAny } = contracts;
    const input = {
      ...at,
      actions: many,
      branch: "fix/thing",
      message: "Fix the thing",
    };
    const worker = gitlab(answering({}, commit));
    const result = await worker.run(call(plain, input));
    assert.equal(result._tag, "Success");
    const isSent = Schema.is(
      Schema.Struct({ actions: Schema.Array(Schema.Unknown) })
    );
    const body = worker.sent.find((sent) => !isLook(sent))?.body;
    assert.ok(isSent(body));
    assert.equal(body.actions.length, 1000);
    assert.ok(!Schema.is(commitFilesAny.input)(input));
  });

  const files: readonly Fields[] = many;
  const content = "x";
  test.each<[string, Fields]>([
    ["is a YAML file", { action: "update", content, file_path: "ci/a.yml" }],
    [
      "was a YAML file",
      { action: "move", file_path: "a.txt", previous_path: "ci/a.yml" },
    ],
    [
      "is the project's own for its pipelines",
      { action: "update", content, file_path: "ci/main" },
    ],
  ])("asks when only one of them %s, wherever it stands", async (_, other) => {
    await Promise.all(
      [0, 500, 999].map(async (place) => {
        const actions = files.with(place, other);
        await asksInstead(commitFiles, named("ci/main"), { actions });
      })
    );
  });

  test("refuses a field any of them does not take", async () => {
    const actions = files.with(999, { ...files[999], last_commit_id: "x" });
    assert.deepEqual(await commitFiles.wrong({ actions }), {
      failed: true,
      sent: 0,
    });
  });
});

test.each([approveMr, editMr, replyMr, reviewMr])(
  "$id refuses where a merge request may merge by itself",
  async (one) => {
    await Promise.all(
      [true, undefined].map(async (merge_when_pipeline_succeeds) => {
        await asksInstead(one, {
          [`${P}/merge_requests/12`]: says({
            ...there,
            merge_when_pipeline_succeeds,
          }),
        });
      })
    );
  }
);

test.each([commitFiles, createBranch])(
  "$id refuses while any open merge request may merge by itself",
  async (one) => {
    const waiting = { ...there, merge_when_pipeline_succeeds: true };
    const silent = { ...there, merge_when_pipeline_succeeds: null };
    const lists = [
      ok([there, waiting]),
      ok([silent]),
      refusal(403),
      endless(there),
    ];
    await Promise.all(
      lists.map(async (answer) => {
        await asksInstead(one, { [`${P}/merge_requests`]: answer });
      })
    );
  }
);

test("one plain commit asks GitLab fifteen times with a merge request open from its branch, the commit included", async () => {
  const { sent } = await commitFiles.run();
  assert.equal(sent, 15);
});

test("changing who can read an issue asks, either way", async () => {
  await asksInstead(editIssue, {}, { confidential: true });
  await asksInstead(editIssue, {}, { confidential: false });
});

test("a draft marked ready asks where a pipeline can start, though no title is given", async () => {
  const title_now = "Draft: Fix the thing";
  const draft = {
    [`${P}/merge_requests/12`]: ok({ ...there, title: title_now }),
  };
  await runs(editMr, draft, { draft: false, title_now });
  await asksInstead(
    editMr,
    { ...draft, [`${P}/pipelines`]: ok([{ id: 1 }]) },
    { draft: false, title_now }
  );
});

test("closing a merge request asks, since it stops its environments", async () => {
  await asksInstead(editMr, {}, { state: "close" });
});

test("a merge request says which project it goes to, whatever its target", async () => {
  await Promise.all(
    [{}, { target_branch: "next" }].map(async (target) => {
      const { run, sent } = gitlab(answering({}, mergeRequest));
      const input = { ...at, source_branch: "fix/thing", title: "Fix" };
      await run(call(contracts.createMr, { ...input, ...target }));
      const { body } = sent.at(-1) ?? {};
      assert.ok(
        Schema.is(Schema.Struct({ target_project_id: Schema.Int }))(body)
      );
      assert.equal(body.target_project_id, 42);
    })
  );
});

test.each<[string, Open, Fields, string]>([
  ["assignee", editIssue, { assignees: ["ada"] }, "issues/3"],
  ["assignee", editMr, { assignees: [] }, "merge_requests/12"],
  ["reviewer", editMr, { reviewers: [] }, "merge_requests/12"],
])("taking another %s off asks", async (people, one, other, path) => {
  await runs(one, {}, other);
  const its = one === editIssue ? { ...issue, author: user } : there;
  await Promise.all(
    [[user, somebody], undefined].map(async (others) => {
      const now = says({ ...its, [`${people}s`]: others });
      await asksInstead(one, { [`${P}/${path}`]: now }, other);
    })
  );
});

test("a merge request that deletes its branch asks, one that keeps it runs", async () => {
  await asksInstead(createMr, {}, { remove_source_branch: true });
  await runs(createMr, {}, { remove_source_branch: false });
});

test("a branch is made from another one, never from itself", async () => {
  await runs(commitFiles, {}, { start_branch: "main" });
  const alike = [
    { branch: "next", start_branch: "next" },
    { branch: "next", start_branch: "refs/heads/next" },
    { branch: "refs/heads/next", start_branch: "next" },
  ];
  await Promise.all(
    alike.map(async (branches) => {
      assert.deepEqual(await commitFiles.wrong(branches), {
        failed: true,
        sent: 0,
      });
    })
  );
});

test("a commit to the default branch asks, or where GitLab names none", async () => {
  await asksInstead(commitFiles, {}, { branch: "main", start_branch: "next" });
  // A branch has one name here, so none passes for another one.
  const spelled = await commitFiles.wrong({ branch: "refs/heads/main" });
  assert.deepEqual(spelled, { failed: true, sent: 0 });
  await Promise.all(
    [null, undefined].map(async (default_branch) => {
      await asksInstead(commitFiles, {
        [NAMED]: says({ ...mine, default_branch }),
      });
    })
  );
});

test.each<[string, Open, Fields]>([
  ["description of createIssue", createIssue, { description: "/close" }],
  ["description of editIssue", editIssue, { description: "/close" }],
  ["comment of closeIssue", closeIssue, { comment: "/close" }],
  ["body of commentIssue", commentIssue, { body: "/close" }],
  ["description of createMr", createMr, { description: "/merge" }],
  ["description of editMr", editMr, { description: "/merge" }],
  ["body of commentMr", commentMr, { body: "/merge" }],
  ["body of replyMr", replyMr, { body: "/merge" }],
])("a command in the %s sends nothing", async (_, one, other) => {
  assert.deepEqual(await one.wrong(other), { failed: true, sent: 0 });
});

test.each(all)("$id refuses a field it does not take", async (one) => {
  assert.deepEqual(await one.wrong({ colour: "red" }), {
    failed: true,
    sent: 0,
  });
});

test.each(all)("$id looks as the account it writes as", async (one) => {
  const home = await one.run({}, { account: "home" });
  assert.deepEqual([home.refused, home.as], [null, ["home"]]);
  // Without a name every request still says whose it is: the default may change in between.
  const byDefault = await one.run();
  assert.deepEqual([byDefault.refused, byDefault.as], [null, ["work"]]);
});

/**
 * Following one thing for a chat: starting and stopping keep the deployment's default, and the look is
 * the worker's own. They write only this worker's record, in any project.
 */
const WATCH = /::(?:(?:un)?watch|watch-look)$/u;
const hasNoRule = (id: string) =>
  /::(?:describe|on-)/u.test(id) || WATCH.test(id);

/** For the ide worker alone, once the person asked for a project to be cloned: closed to agents. */
const FOR_THE_IDE = ["gitlab::relay::close", "gitlab::relay::open"];

/** What the person changed by their clicks, for their own eyes on the page: closed to agents. */
const FOR_THE_PAGE = ["gitlab::items::clicks"];
const CLOSED = [...FOR_THE_IDE, ...FOR_THE_PAGE];

/** What concerns nobody else in any project, so it has none beside it that asks. */
const ASKS_NOWHERE = [
  "gitlab::project::create",
  "gitlab::on-account-removed",
  "gitlab::todo::done",
  ...FOR_THE_IDE,
];
test("what runs without asking has one beside it that asks, but for a few", () => {
  const specs = Object.values(contracts).filter(
    Schema.is(
      Schema.Struct({
        id: Schema.String,
        onBehalf: Schema.optionalKey(Schema.Unknown),
      })
    )
  );
  const ids = new Set(specs.map(({ id }) => id));
  assert.deepEqual(
    specs.flatMap(({ id, onBehalf }) =>
      onBehalf === "nobody_else" && !WATCH.test(id) && !ids.has(`${id}-any`)
        ? [id]
        : []
    ),
    ASKS_NOWHERE
  );
});

test("the permissions let an agent call only what reads or runs without asking", () => {
  const rules = readFileSync(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  for (const id of CLOSED) {
    assert.ok(rules.includes(`\n  - "!${id}"\n`), `${id} is denied by name`);
  }
  const allowed = rules.matchAll(/^ {2}- (?<id>gitlab::\S+)$/gmu);
  const isOpen = Schema.is(
    Schema.Union([
      Schema.Struct({ id: Schema.String, readOnly: Schema.Literal(true) }),
      Schema.Struct({
        id: Schema.String,
        onBehalf: Schema.Literal("nobody_else"),
      }),
    ])
  );
  const runsFreely = Object.values(contracts).flatMap((one) =>
    isOpen(one) && !hasNoRule(one.id) && !CLOSED.includes(one.id)
      ? [one.id]
      : []
  );
  assert.deepEqual(
    Array.from(allowed, ({ groups }) => groups?.id ?? "").toSorted(),
    runsFreely.toSorted()
  );
});

test.each<[string, Open, Fields]>([
  ["closing the issue", closeIssue, { comment: "Done." }],
  ["resolving the thread", replyMr, { resolve: true }],
])(
  "when %s fails, the failure says the comment was sent",
  async (_, one, other) => {
    const { refused, writes } = await one.run({}, other, "PUT");
    assert.equal(writes.length, 2);
    assert.equal(refused?.status, 403);
    assert.match(refused.reason, /^the comment was sent, so leave it out/u);
  }
);

test("and keeps everything else GitLab's refusal says", async () => {
  const rest = {
    code: "other",
    redirected_to: "gitlab.example.net",
    retry_after: 5,
    service: "GitLab",
    status: 302,
  };
  const refused = new contracts.ServiceRefused({ ...rest, reason: "No." });
  const said = await Effect.runPromise(
    Effect.flip(afterComment(Effect.fail(refused)))
  );
  assert.ok(said instanceof contracts.ServiceRefused);
  const { code, redirected_to, retry_after, service, status } = said;
  assert.match(said.reason, /^the comment was sent, .*: No\.$/u);
  assert.deepEqual({ code, redirected_to, retry_after, service, status }, rest);
});

test("and does not say so when there was none", async () => {
  const { refused } = await closeIssue.run({}, {}, "PUT");
  assert.equal(refused?.status, 403);
  assert.doesNotMatch(refused.reason, /comment/u);
});

test("GitLab's own refusal of the project is handed on", async () => {
  const worker = gitlab(refusal(404));
  const result = await worker.run(
    call(contracts.createIssue, { ...at, description: "It stops.", title: "x" })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 404);
});
