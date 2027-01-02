// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen, and never pushes out what the call does, whom it
// tells or whose account it is; what may not be shortened and does not fit is refused.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import {
  approveMrAny,
  commentIssueAny,
  commitFilesAny,
  createIssueAny,
  describeApi,
  describeCreateBranchAny,
  describeCancelJob,
  describeCancelPipeline,
  describeDeleteBranch,
  describePlayJob,
  describeRetryJob,
  describeRetryPipeline,
  describeRunPipeline,
  describeApproveMrAny,
  describeCommentIssueAny,
  describeCommitFilesAny,
  describeCreateIssueAny,
  describeCreateMrAny,
  describeEditIssueAny,
  describeEditMrAny,
  describeMergeMrAny,
  describeSetVariable,
  editIssueAny,
  mergeMrAny,
  NotWhatWasApproved,
  setVariable,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import { changes } from "./changes.ts";
import {
  allowShownWhole,
  fromSession,
  gate,
  gitlab,
  issue,
  mergeRequest,
  ok,
  project as engine,
  SESSION,
  variable,
} from "./fixtures.ts";

const SHOWN = 256;
const TEXTS = [
  ["long words", "Road trip ".repeat(25)],
  ["control characters", "\u0001".repeat(250)],
  ["quotes", '". As account "other" '.repeat(11)],
  ["characters that turn the line round", "\u202E".repeat(250)],
] as const;

for (const [index, one] of changes.entries()) {
  test(`${index + 1}. ${one.id} fits what the gate shows, whatever its texts hold`, async () => {
    const lines = await Promise.all(
      TEXTS.map(async ([, text]) => await one.longest(text))
    );
    for (const line of lines) {
      assert.ok(line.length <= SHOWN, `${line.length}: ${line}`);
      assert.match(line, /\. As (?:(?:account )?"a{16}"|a{16})$/u);
      assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
    }
  });
}

const onIssue = { iid: 3, project: "team/engine", title_now: "Broken" };
const onMr = { iid: 12, project: "team/engine", title_now: "Fix" };

test("whom a call names is never shortened: more than can be shown is refused, and the line says so", async () => {
  const body = Array.from({ length: 30 }, (_, at) => `@person-${at}`).join(" ");
  const input = { ...onIssue, body };
  assert.match(
    await lineOf(describeCommentIssueAny, input),
    /^This will be refused: the person could not read all/u
  );
  gate.decide("person_allows", SESSION, commentIssueAny.id, input);
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(commentIssueAny, input, fromSession));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a call that changes nothing, or names a project by number, is refused before anything is sent", async () => {
  const { run, sent } = gitlab(ok({}));
  const results = [
    await run(call(editIssueAny, onIssue, fromSession)),
    await run(call(approveMrAny, { ...onMr, project: "42" }, fromSession)),
  ];
  for (const { _tag } of results) {
    assert.equal(_tag, "Failure");
  }
  assert.equal(sent.length, 0);
});

test("the line says that a call changes nothing, whether or not the engine's own field is beside it", async () => {
  const lines = await Promise.all(
    [{}, { _caller_worker_id: "c-1" }].flatMap((beside) => [
      lineOf(describeEditIssueAny, { ...onIssue, ...beside }),
      lineOf(describeEditMrAny, { ...onMr, ...beside }),
    ])
  );
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.match(line, /^This will be refused: it changes nothing/u);
  }
});

test("a command in a text is refused with the function that does it, approved or not", async () => {
  const input = { ...onIssue, body: "Looks good\n/merge" };
  assert.match(
    await lineOf(describeCommentIssueAny, input),
    /^This will be refused: .*use gitlab::mr::merge/u
  );
  gate.decide("person_allows", SESSION, commentIssueAny.id, input);
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(commentIssueAny, input, fromSession));
  assert.match(String(result), /gitlab::mr::merge|Failure/u);
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a commit message is no place GitLab runs commands from, so one there passes", async () => {
  const input = {
    actions: [{ action: "delete" as const, file_path: "src/a.ts" }],
    branch: "main",
    message: "Release\n\n/tag v1",
    project: "team/engine",
  };
  assert.equal(
    await lineOf(describeCommitFilesAny, input),
    'Commit "Release\\n\\n/tag v1" to "main" of GitLab team/engine: delete "src/a.ts". A set merge into it may go or stop, one from it stops, approvals may go. May deploy, use paid CI, stop older pipelines. Tells who is in its MRs. As default account'
  );
  allowShownWhole(commitFilesAny, input);
  const { run, sent } = gitlab(
    ok({ author_name: "Ada", id: "c2", short_id: "c2", title: "Release" })
  );
  const result = await run(call(commitFilesAny, input, fromSession));
  assert.equal(result._tag, "Success");
  assert.equal(sent.filter(({ method }) => method === "POST").length, 1);
});

const commitOf = (
  ...actions: (typeof commitFilesAny.input.Type)["actions"]
): typeof commitFilesAny.input.Type => ({
  actions,
  branch: "main",
  message: "Tidy",
  project: "team/engine",
});

const FILES: readonly (readonly [
  (typeof commitFilesAny.input.Type)["actions"][number],
  string,
])[] = [
  [
    { action: "move", content: "hi", file_path: "b", previous_path: "a" },
    'move "a" to "b" and REWRITE it as "hi"',
  ],
  [{ action: "move", file_path: "b", previous_path: "a" }, 'move "a" to "b"'],
  [
    { action: "chmod", executable: true, file_path: "c" },
    'make "c" executable',
  ],
  [
    { action: "chmod", executable: false, file_path: "c" },
    'make "c" not executable',
  ],
  [
    { action: "create", base64: true, content: "/wAB", file_path: "e" },
    'create "e" as 3 bytes',
  ],
  [
    { action: "update", base64: true, content: "aGk=", file_path: "f" },
    'update "f" as 2 bytes, "hi"',
  ],
];
for (const [action, said] of FILES) {
  test(`a commit says what becomes of each file: ${said}`, async () => {
    assert.equal(
      await lineOf(describeCommitFilesAny, commitOf(action)),
      `Commit "Tidy" to "main" of GitLab team/engine: ${said}. A set merge into it may go or stop, one from it stops, approvals may go. May deploy, use paid CI, stop older pipelines. Tells who is in its MRs. As default account`
    );
  });
}

const NO_FILES = [
  [{ action: "chmod", file_path: "a" }, /chmod needs executable/u],
  [{ action: "move", file_path: "a" }, /move needs previous_path/u],
  [{ action: "update", file_path: "a" }, /update needs content/u],
  [
    { action: "delete", content: "x", file_path: "a" },
    /delete takes no content/u,
  ],
] as const;
for (const [action, why] of NO_FILES) {
  test(`a file in a commit is refused when what it says would do nothing: ${why.source}`, async () => {
    assert.match(await lineOf(describeCommitFilesAny, commitOf(action)), why);
  });
}

test("a refused field is named only in the approval line", async () => {
  const input = { ...onIssue, assignee_ids: [7], state: "close" as const };
  assert.match(
    await lineOf(describeEditIssueAny, input),
    /^This will be refused: it takes no field assignee_ids, only /u
  );
  // As an agent sends it: whatever JSON it wrote, which no contract of its own encoded.
  const asAgent = defineFunction({
    description: "Any call of the function.",
    id: editIssueAny.id,
    input: Schema.Json,
    output: Schema.Json,
  });
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(asAgent, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.match(
    String(result.failure),
    /it takes no field …, only account, iid/u
  );
  assert.equal(sent.length, 0);
});

test("whom an issue's title mentions is said, new or changed", async () => {
  const title = "Ask @ada";
  assert.match(
    await lineOf(describeCreateIssueAny, { project: "team/engine", title }),
    /Tells @ada, watchers/u
  );
  assert.match(
    await lineOf(describeEditIssueAny, { ...onIssue, title }),
    /Tells @ada, followers/u
  );
});

test("a merge request's title closes and tells as its description does, cut or not", async () => {
  const text = `${"Because ".repeat(40)}cc @grace.hopper. Closes #5`;
  const title = "Fix, closes #4, ask @ada";
  const both = /may close #4, #5[.,] .*tells @ada, @grace\.hopper[.,] /iu;
  assert.match(
    await lineOf(describeCreateMrAny, {
      description: text,
      project: "team/engine",
      source_branch: "fix",
      title,
    }),
    both
  );
  assert.match(
    await lineOf(describeEditMrAny, { ...onMr, description: text, title }),
    both
  );
});

const KEEPS = {
  ...onMr,
  checks: "none",
  into: "main",
  remove_source_branch: false,
};
const keeping = (force_remove_source_branch: boolean | null) =>
  gitlab(({ method, path }) => {
    if (path.endsWith("/pipelines") || path.endsWith("/environments")) {
      return path.endsWith("/pipelines") ? ok([]) : { body: {}, status: 403 };
    }
    return method === "GET" && path.endsWith("/projects/team%2Fengine")
      ? ok(engine)
      : ok({ ...mergeRequest, force_remove_source_branch, title: "Fix" });
  });
test("a merge that keeps the branch is refused when the merge request is set to delete it", async () => {
  assert.match(
    await lineOf(describeMergeMrAny, KEEPS),
    / now, later pushes, no checks(?: for it)?\. Keeps its branch\. .* May squash, /u
  );
  gate.allow(mergeMrAny, KEEPS, SESSION);
  const { run, sent } = keeping(true);
  const result = await run(call(mergeMrAny, KEEPS, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "also_deletes_its_branch");
  assert.equal(sent.length, 1);
});

test.each([false, null])(
  "and tells GitLab to keep it, also where nobody chose: %s",
  async (chosen) => {
    gate.allow(mergeMrAny, KEEPS, SESSION);
    const { run, sent } = keeping(chosen);
    const result = await run(call(mergeMrAny, KEEPS, fromSession));
    assert.equal(result._tag, "Success", JSON.stringify(result));
    assert.deepEqual(sent.at(-1)?.body, { should_remove_source_branch: false });
  }
);

test("a variable's protection taken away is said in words, and how it was comes back without its value", async () => {
  const input = {
    key: "RELEASE",
    project: "team/engine",
    protected: false,
    replaces: true,
    value: "1.3",
  };
  assert.match(
    await lineOf(describeSetVariable, input),
    /to "1\.3", NOT protected: every branch gets it; the value it REPLACES/u
  );
  gate.allow(setVariable, input, SESSION);
  const { run } = gitlab(ok({ ...variable, protected: true }));
  const result = await run(call(setVariable, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.before?.protected, true);
  assert.doesNotMatch(JSON.stringify(result.success), /1\.[23]/u);
});

test("an edit hands back what it replaced", async () => {
  const input = { ...onIssue, title: "Still broken" };
  gate.allow(editIssueAny, input, SESSION);
  const { run } = gitlab(({ method }) =>
    ok(method === "GET" ? issue : { ...issue, title: "Still broken" })
  );
  const result = await run(call(editIssueAny, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [result.success.title, result.success.before.title],
    ["Still broken", "Broken"]
  );
});

const NO_PROJECTS = [
  "42",
  "42/",
  "42\nteam/engine",
  "team/engine\n",
  "team/../engine",
  "team//engine",
  "-team/engine",
  "team/engine.git",
  "team%2Fengine",
];
test("a project is GitLab's full path on one line, never a number", async () => {
  const { run, sent } = gitlab(ok({}));
  const results = await Promise.all(
    NO_PROJECTS.map(
      async (project) =>
        await run(call(approveMrAny, { ...onMr, project }, fromSession))
    )
  );
  for (const { _tag } of results) {
    assert.equal(_tag, "Failure");
  }
  assert.equal(sent.length, 0);
});

test("a merge or an approval without a commit says it covers what is pushed later", async () => {
  assert.match(
    await lineOf(describeMergeMrAny, {
      ...onMr,
      checks: "none",
      into: "main",
      remove_source_branch: true,
    }),
    /into "main" now, later pushes, no checks(?: for it)?\. (?:Deletes branch, retargets MRs, cancels set merges\. .*|Ends branch, issues, envs\.) May squash, /u
  );
  assert.match(
    await lineOf(describeApproveMrAny, onMr),
    /, later pushes too\. /u
  );
});

test("a secret variable's line says it is refused, and not its value", async () => {
  const line = await lineOf(describeSetVariable, {
    key: "TOKEN",
    masked: true,
    project: "team/engine",
    replaces: false,
    value: "s3cr3t",
  });
  assert.match(line, /^This will be refused: /u);
  assert.ok(!line.includes("s3cr3t"));
});

test("a line without room cuts only texts, and refuses what still does not fit", async () => {
  const input = {
    account: "company",
    description: "Because ".repeat(50),
    project: "a-company/team-platform/engine-service",
    reviewers: ["ada", "grace.hopper"],
    source_branch: "feature/PLAT-1234-faster",
    title: "Make the engine start faster than it did",
  };
  assert.equal(
    await lineOf(describeCreateMrAny, input),
    'Open MR "Make the …" in a-company/team-platform/engine-service: feature/PLAT-1234-faster to default branch, reviewers @ada, @grace.hopper, description "Because B…", SQUASH?, KEEPS BRANCH. MAY DEPLOY, PAID CI, FREE KEEPS FIRST, TELLS WATCHERS. As company'
  );
  assert.match(
    await lineOf(describeCreateMrAny, {
      ...input,
      labels: ["a label with a name of its own", "and another one of those"],
      target_branch: "release/2027-01-the-first-of-the-year",
    }),
    /^This will be refused: the person could not read all/u
  );
});

test("a milestone title that more than one has is refused, and nothing is opened", async () => {
  const input = { milestone: "Q3", project: "team/engine", title: "Broken" };
  gate.allow(createIssueAny, input, SESSION);
  const { run, sent } = gitlab(
    ok([
      { id: 1, title: "Q3" },
      { id: 2, title: "Q3" },
    ])
  );
  const result = await run(call(createIssueAny, input, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "ambiguous");
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET"]
  );
});

test("a comma in a label is refused, since GitLab would read two", async () => {
  const input = { ...onIssue, add_labels: ["a,b"] };
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(editIssueAny, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /holds no comma/u);
  assert.equal(sent.length, 0);
});

test("a label put on something is said to be made when there is none, one taken off is not", async () => {
  const line = await lineOf(describeEditMrAny, {
    ...onMr,
    add_labels: ["bug"],
    remove_labels: ["p1"],
  });
  assert.match(line, /: label "bug" \(made if missing\), unlabel "p1"\. /u);
});

const MERGES = "If set to, it then merges by itself. May deploy, use paid";
const FOLLOWS = [
  [{ title: "Ship it" }, MERGES],
  [{ description: "For PLAT-4" }, MERGES],
  [
    { state: "close" },
    "Cancels a set merge. Stops its environments. May deploy, use paid",
  ],
  [{ state: "close", title: "Ship it" }, "Stops its environments. May deploy"],
  [{ state: "reopen" }, "reopen. Removes its approvals. May deploy, use paid"],
  [{ state: "reopen", title: "Ship it" }, `Removes its approvals. ${MERGES}`],
  [
    { state: "reopen", description: "For PLAT-4" },
    `Removes its approvals. ${MERGES}`,
  ],
  [
    { target_branch: "next", title: "Ship it" },
    "Cancels a set merge. May undo approvals. Runs even a fork's code with project secrets. May deploy, use paid",
  ],
] as const;
for (const [edit, follows] of FOLLOWS) {
  test(`changing a merge request's ${Object.keys(edit).join(" and ")} says what goes along: ${follows}`, async () => {
    const line = await lineOf(describeEditMrAny, { ...onMr, ...edit });
    assert.ok(line.includes(follows), line);
  });
}

test("changing only a merge request's people or labels says nothing of a merge or a deploy", async () => {
  const line = await lineOf(describeEditMrAny, {
    ...onMr,
    assignees: ["ada"],
    remove_labels: ["bug"],
  });
  assert.doesNotMatch(line, /merge[sd]? |deploy/u);
});

/** Names as long as a company's are: a project of 80 characters, a branch of 50. */
const LONG = {
  project:
    "a-company-in-europe/platform-and-tooling/team-engine/service/engine-start-worker",
};
const COMPANY = { account: "company" };
const LONG_BRANCH = "feature/PLAT-1234-make-the-engine-start-much-faste";
const TITLE = "Make the engine start faster than it did before";
/** What a merge sets off takes half its line, so into a branch of 50 its project may have 47 characters; as may one
 * opened from such a branch into one of 40. */
const MERGED = "a-company-in-europe/platform-tools/engine-start";
const onLongMr = { ...LONG, iid: 12_345, title_now: TITLE };
const onLongRun = { ...LONG, ref: LONG_BRANCH };
const ofApi = (path: string, now: Readonly<Record<string, string>>) => ({
  now,
  path: `/api/v4/projects/${encodeURIComponent(LONG.project)}${path}`,
});
const ofMr = { "merge request": TITLE };
/** What starts, moves or ends something. */
const longOnes = (as: { readonly account?: string }) => [
  lineOf(describeEditMrAny, { ...as, ...onLongMr, state: "close" }),
  lineOf(describeEditMrAny, {
    ...as,
    ...onLongMr,
    target_branch: LONG_BRANCH.slice(0, 46),
  }),
  lineOf(describeEditMrAny, { ...as, ...onLongMr, title: TITLE }),
  lineOf(describeApproveMrAny, { ...as, ...onLongMr, sha: "a".repeat(40) }),
  lineOf(describeRunPipeline, { ...as, ...onLongRun }),
  lineOf(describeRetryPipeline, {
    ...as,
    ...onLongRun,
    pipeline_id: 1_234_567_890,
  }),
  lineOf(describeRetryJob, {
    ...as,
    ...onLongRun,
    job_id: 12_345_678_901,
    name: "deploy to production",
  }),
  lineOf(describePlayJob, {
    ...as,
    ...onLongRun,
    job_id: 12_345_678_901,
    name: "deploy to production",
    variables: { TARGET: "eu" },
  }),
  lineOf(describeDeleteBranch, {
    ...as,
    name: LONG_BRANCH,
    project: LONG.project,
  }),
  lineOf(describeCommitFilesAny, {
    ...as,
    ...LONG,
    actions: [
      { action: "update", content: TITLE, file_path: "src/engine/start.ts" },
    ],
    // All that a push does is in its line, so a project this long leaves less room for the branch.
    branch: "feature/PLAT-1234-start-faster",
    message: TITLE,
  }),
  lineOf(describeApi, {
    ...as,
    ...ofApi("/merge_requests/12345/rebase", ofMr),
    method: "PUT",
  }),
  lineOf(describeApi, {
    ...as,
    ...ofApi("/merge_requests/12345/cancel_merge_when_pipeline_succeeds", ofMr),
    method: "POST",
  }),
  lineOf(describeApi, {
    ...as,
    ...ofApi("/merge_requests/12345/pipelines", ofMr),
    method: "POST",
  }),
  lineOf(describeApi, {
    ...as,
    ...ofApi("/pipeline_schedules/123/play", {
      schedule: "Every night",
      "schedule's branch": "main",
    }),
    method: "POST",
  }),
  lineOf(describeEditIssueAny, {
    ...as,
    ...LONG,
    iid: 12_345,
    state: "close",
    title: TITLE,
    title_now: TITLE,
  }),
  lineOf(describeCreateIssueAny, { ...as, ...LONG, title: TITLE }),
  lineOf(describeCreateBranchAny, {
    ...as,
    ...LONG,
    name: LONG_BRANCH,
    ref: "main",
  }),
  lineOf(describeCreateMrAny, {
    ...as,
    ...LONG,
    source_branch: LONG_BRANCH,
    target_branch: "main",
    title: TITLE,
  }),
];
const ACCOUNTS: readonly { readonly account?: string }[] = [COMPANY, {}];
for (const as of ACCOUNTS) {
  for (const [index, line] of longOnes(as).entries()) {
    test(`${index + 1}. a line with long names fits, as ${as.account ?? "the default"}, and names them whole`, async () => {
      const said = await line;
      assert.doesNotMatch(said, /^This will be refused/u);
      assert.ok(said.length <= SHOWN);
      assert.ok(said.includes(LONG.project));
    });
  }
}

test("a short line says all that a full one does", async () => {
  const merge = {
    ...onLongMr,
    ...COMPANY,
    checks: "2 failed",
    into: LONG_BRANCH,
    project: MERGED,
    remove_source_branch: true,
    when_pipeline_succeeds: true,
  };
  assert.equal(
    await lineOf(describeMergeMrAny, { ...merge, sha: "ab12".repeat(10) }),
    `Merge ${MERGED}!12345 "Make …"@ab12ab1 into feature/PLAT…-much-faste after CI, 2 CHECKS FAILED, SQUASH?. ENDS BRANCH+ISSUES+ENVS, MAY MOVE/CANCEL/MERGE MRS, DEPLOY, PAID CI, STOP CI, TELLS FOLLOWERS, MRS. As company`
  );
  assert.match(await lineOf(describeMergeMrAny, merge), /LATER PUSHES into /u);
  assert.equal(
    await lineOf(describeEditMrAny, {
      ...onLongMr,
      ...COMPANY,
      target_branch: LONG_BRANCH,
    }),
    `Change ${LONG.project}!12345 "Make …": into ${LONG_BRANCH}. UNDOES SET MERGE+APPROVALS, FORK GETS SECRETS, MAY DEPLOY, PAID CI, TELLS FOLLOWERS. As company`
  );
});

test("a merge says its branch whole while there is room, and a branch no id settles is never cut", async () => {
  const ROOMY = LONG_BRANCH.slice(0, 17);
  const merge = {
    ...onLongMr,
    checks: "passed",
    into: ROOMY,
    project: MERGED,
    remove_source_branch: false,
    squash: false,
  };
  const said = await lineOf(describeMergeMrAny, merge);
  assert.ok(
    said.includes(
      ` into ${ROOMY} now, CHECKS PASSED, NO SQUASH. KEEPS BRANCH, `
    )
  );
  const target_branch = `${LONG_BRANCH}-${"and-on".repeat(6)}`;
  assert.match(
    await lineOf(describeEditMrAny, { ...onLongMr, target_branch }),
    /^This will be refused/u
  );
});

const called = (as: { readonly account?: string }) =>
  as.account ?? "the default";
for (const as of ACCOUNTS) {
  for (const squash of [true, false]) {
    test(`a merge with every option fits with long names, ${squash ? "" : "not "}squashed, as ${called(as)}`, async () => {
      const said = await lineOf(describeMergeMrAny, {
        ...as,
        ...onLongMr,
        checks: "unclear",
        into: LONG_BRANCH,
        project: MERGED,
        remove_source_branch: true,
        sha: "a".repeat(40),
        squash,
        when_pipeline_succeeds: true,
      });
      assert.doesNotMatch(said, /^This will be refused/u);
      assert.match(
        said,
        squash
          ? /, CHECKS UNCLEAR, SQUASH ON\?\. /u
          : /, CHECKS UNCLEAR, NO SQUASH\. /u
      );
    });
  }

  test(`a new variable's line fits with a long project, as ${called(as)}`, async () => {
    const said = await lineOf(describeSetVariable, {
      ...as,
      ...LONG,
      key: "ENGINE_RELEASE_VERSION",
      replaces: false,
      value: "2027.01.31",
    });
    assert.match(said, /FOR EVERY BRANCH, EXPANDS \$, SHOWN IN LOGS/u);
  });
}

for (const { project, ref } of [
  { project: "team/engine", ref: "main" },
  onLongRun,
]) {
  test(`cancelling on ${ref} says that a later stage may start, a deploy among it`, async () => {
    const lines = await Promise.all([
      lineOf(describeCancelPipeline, {
        pipeline_id: 1_234_567_890,
        project,
        ref,
      }),
      lineOf(describeCancelJob, {
        job_id: 12_345_678_901,
        name: "deploy to production",
        project,
        ref,
      }),
    ]);
    for (const line of lines) {
      assert.match(line, /stops halfway|HALTS A DEPLOY/u);
      assert.match(line, /A set merge may follow|MAY MERGE/u);
      assert.match(
        line,
        /may deploy, use paid CI|MAY MERGE, DEPLOY, PAID CI/iu
      );
    }
  });
}

test("a new issue is said to be open to all who see the project unless it is not", async () => {
  const broken = { description: "x", project: "team/engine", title: "Broken" };
  assert.equal(
    await lineOf(describeCreateIssueAny, broken),
    await lineOf(describeCreateIssueAny, { ...broken, confidential: false })
  );
});

test("a new variable is said to be as GitLab makes it, one that is there only as the call has it", async () => {
  const release = {
    key: "RELEASE",
    project: "team/engine",
    replaces: false,
    value: "1.3",
  };
  const line = await lineOf(describeSetVariable, release);
  assert.equal(
    line,
    await lineOf(describeSetVariable, {
      ...release,
      masked: false,
      protected: false,
      raw: false,
    })
  );
  assert.match(
    line,
    /NOT protected: every branch gets it, \$ in it expanded, shown in job logs\. /u
  );
  assert.doesNotMatch(
    await lineOf(describeSetVariable, { ...release, replaces: true }),
    /protected|expanded|logs/u
  );
});

for (const as of ACCOUNTS) {
  test(`opening a merge request into a branch of 40 characters fits with long names, as ${called(as)}`, async () => {
    const target_branch = LONG_BRANCH.slice(0, 40);
    const said = await lineOf(describeCreateMrAny, {
      ...as,
      project: MERGED,
      source_branch: LONG_BRANCH,
      target_branch,
      title: TITLE,
    });
    assert.ok(
      said.includes(
        ` in ${MERGED}: ${LONG_BRANCH} to ${target_branch}, SQUASH?, KEEPS BRANCH. MAY DEPLOY, PAID CI, ASK CODE OWNERS, TELLS WATCHERS. `
      ),
      said
    );
  });
}

test("every write that pushes says that a merge may follow, with long names too", async () => {
  const to = { actions: [{ action: "delete", file_path: "a.ts" }] } as const;
  const lines = async (project: string, branch: string, merged = project) =>
    await Promise.all([
      lineOf(describeCommitFilesAny, {
        ...to,
        branch,
        message: TITLE,
        project,
      }),
      lineOf(describeCommitFilesAny, {
        ...to,
        branch,
        message: TITLE,
        project,
        start_branch: "develop",
      }),
      lineOf(describeCreateBranchAny, { name: branch, project, ref: "main" }),
      lineOf(describeMergeMrAny, {
        checks: "12 failed",
        iid: 12_345,
        into: branch,
        project: merged,
        remove_source_branch: true,
        sha: "a".repeat(40),
        title_now: TITLE,
        when_pipeline_succeeds: true,
      }),
      lineOf(describeApi, {
        method: "PUT",
        now: ofMr,
        path: `/api/v4/projects/${encodeURIComponent(project)}/merge_requests/12345/rebase`,
      }),
      lineOf(describeApi, {
        body: { skip_ci: true },
        method: "PUT",
        now: ofMr,
        path: `/api/v4/projects/${encodeURIComponent(project)}/merge_requests/12345/rebase`,
      }),
    ]);
  const short = await lines("team/engine", "main");
  const long = await lines(LONG.project, LONG_BRANCH, MERGED);
  for (const line of [...short, ...long]) {
    assert.doesNotMatch(line, /^This will be refused/u);
    assert.match(
      line,
      /may merge|move\/cancel\/merge MRs|May squash, merge\/cancel others|set merges? (?:may follow|into it may go)/iu
    );
  }
});

test("a commit to a branch that is there tells who takes part in its merge requests", async () => {
  const commit = {
    actions: [{ action: "delete", file_path: "a.ts" }],
    branch: "develop",
    message: "Drop a",
    project: "team/engine",
  } as const;
  assert.match(
    await lineOf(describeCommitFilesAny, commit),
    /\. A set merge into it may go or stop, one from it stops, approvals may go\. May deploy, use paid CI, stop older pipelines\. Tells who is in its MRs\. /u
  );
  assert.doesNotMatch(
    await lineOf(describeCommitFilesAny, { ...commit, start_branch: "main" }),
    /Tells/u
  );
});

test("a branch that could be read as something else keeps its quotes in a short line", async () => {
  const ref = `release,for-good${"-and-on".repeat(10)}`;
  const said = await lineOf(describeRunPipeline, { ...LONG, ref });
  assert.match(said, /MAY MERGE, DEPLOY, PAID CI, STOP CI/u);
  assert.ok(said.includes(` on "${ref}"`));
});

test("an issue without a description says that the project's template goes in, one with a description does not", async () => {
  const broken = { project: "team/engine", title: "Broken" };
  const template =
    /Adds the project's own template, if any, which may tell people and run \/commands/u;
  const lines = await Promise.all(
    [undefined, "", " \n", "\u0085"].map(
      async (description) =>
        await lineOf(
          describeCreateIssueAny,
          description === undefined ? broken : { ...broken, description }
        )
    )
  );
  for (const line of lines) {
    assert.match(line, template);
  }
  assert.doesNotMatch(
    await lineOf(describeCreateIssueAny, {
      ...broken,
      description: "It stops",
    }),
    template
  );
});

test("what starts, retries or cancels a pipeline or a job says that a set merge may follow", async () => {
  const onPipeline = { pipeline_id: 9, project: "team/engine", ref: "main" };
  const onJob = { job_id: 5, name: "a", project: "team/engine", ref: "main" };
  const lines = await Promise.all([
    lineOf(describeRunPipeline, { project: "team/engine", ref: "main" }),
    lineOf(describeRetryPipeline, onPipeline),
    lineOf(describeCancelPipeline, onPipeline),
    lineOf(describeRetryJob, onJob),
    lineOf(describePlayJob, onJob),
    lineOf(describeCancelJob, onJob),
  ]);
  for (const line of lines) {
    assert.match(line, /A set merge may follow\. /u);
    assert.doesNotMatch(line, /fork/u);
  }
});

test("a job or a pipeline of a merge request run again says that it can be a fork's code", async () => {
  const ref = "refs/merge-requests/12/head";
  const onJob = { job_id: 5, name: "a", project: "team/engine", ref };
  const lines = await Promise.all([
    lineOf(describeRetryPipeline, {
      pipeline_id: 9,
      project: "team/engine",
      ref,
    }),
    lineOf(describeRetryJob, onJob),
    lineOf(describePlayJob, onJob),
  ]);
  for (const line of lines) {
    assert.match(line, /Runs even a fork's code with project secrets\. /u);
  }
});

test("a commit that starts a branch from itself is refused, since it would go to the branch that is there", async () => {
  const input = {
    ...commitOf({ action: "delete", file_path: "a" }),
    start_branch: "main",
  };
  assert.match(
    await lineOf(describeCommitFilesAny, input),
    /^This will be refused: start_branch is the branch itself/u
  );
  const { run, sent } = gitlab(ok({}));
  const result = await run(call(commitFilesAny, input, fromSession));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a merge that keeps the branch moves no other merge requests", async () => {
  assert.doesNotMatch(
    await lineOf(describeMergeMrAny, KEEPS),
    /retargets|moves|MOVE/iu
  );
});
