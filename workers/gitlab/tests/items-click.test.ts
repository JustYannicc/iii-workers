// A click on the page of a merge request or an issue: what needed an approval is carried out by the page's
// own call, by the same code, and by nobody else's call. GitLab is the one the item was read from.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, eventText } from "iii-effect";
import type { CallOptions } from "iii-effect";
import { ChangeRefused } from "item-pages/click";
import type { ClicksChange } from "item-pages/click";
import type { Action } from "item-pages/format";
import { stateStandIn } from "item-pages/testing";
import { test } from "vitest";

import {
  changeItem,
  itemFiles,
  NotDone,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import { DOES } from "../src/contracts/items-click.ts";
import { settings } from "../src/settings.ts";
import { headOf, issue, ok, pipeline, user } from "./fixtures.ts";
import {
  detail,
  ISSUE,
  issueAs,
  pressEach,
  readAs,
  theirs,
  thread,
} from "./items-theirs.ts";
import { nodes, person } from "./items-world.ts";
import type { Fields } from "./items-world.ts";
import { HEAD, mine, NAMED, P, somebody, there } from "./own-world.ts";
import type { Answers } from "./own-world.ts";

const PAGE = "browser:tab-1";
const SECRET = "violet-heron-41";

/** Where every change tells somebody: others are in the project, and a pipeline can start. */
const shared = ok({ ...mine, ci_config_path: "ci/all.yml", forks_count: 2 });
const SHARED: Answers = {
  [NAMED]: shared,
  [P]: shared,
  [`${P}/members/all`]: ok([user, somebody]),
};

const clicking = (
  item: Fields = detail(),
  answers: Answers = SHARED,
  {
    caller = PAGE,
    clicks = "all",
    state = stateStandIn("gitlab"),
  }: {
    readonly caller?: string;
    readonly clicks?: ClicksChange;
    readonly state?: ReturnType<typeof stateStandIn>;
  } = {}
) => {
  const events: WideEvent[] = [];
  const gitlab = theirs(item, answers, thread, {
    caller: { worker: caller },
    clicks,
    state,
    onEvent: (event) => {
      events.push(event);
    },
  });
  return { ...gitlab, events, state };
};
type Clicking = ReturnType<typeof clicking>;

const wrote = ({ sent }: Clicking) =>
  sent.filter(
    ({ method, path }) => method !== "GET" && path !== "/api/graphql"
  );
const textIn = Schema.decodeUnknownSync(Schema.String);
const fieldsIn = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);
const doing = ({ input }: Action) => textIn(input.do ?? "");
const isClick = ({ function_id }: Action) => function_id === changeItem.id;

const CALL = {
  body: SECRET,
  do: "mr_comment",
  fixed: { iid: 12, project: "ada/engine", title_now: there.title },
} as const satisfies typeof changeItem.input.Type;

const failing = async (
  gitlab: Clicking,
  input: typeof changeItem.input.Type,
  options?: CallOptions
) => {
  const result = await gitlab.run(call(changeItem, input, options));
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};
const refusedAs = async (
  gitlab: Clicking,
  code: ChangeRefused["code"],
  input: typeof changeItem.input.Type = CALL,
  options?: CallOptions
) => {
  const failure = await failing(gitlab, input, options);
  assert.ok(failure instanceof ChangeRefused, String(failure));
  assert.equal(failure.code, code);
  assert.deepEqual(wrote(gitlab), []);
  return failure;
};

test("turned off, the page gets what it got before, and the function refuses its call", async () => {
  const gitlab = clicking(detail(), SHARED, { clicks: "off" });
  const { all } = await readAs(gitlab);
  assert.ok(!all.some(isClick));
  const merge = all.find(({ action }) => action === "merge");
  assert.equal(merge?.function_id, "gitlab::mr::merge-any");
  assert.equal(merge?.blocked?.name, "needs_approval");
  await refusedAs(gitlab, "unsupported");
});

test("it is off unless somebody turned it on", () => {
  const read = Schema.decodeUnknownSync(settings.schema);
  assert.equal(read({}).console_changes, "off");
  for (const console_changes of ["yes", true, false, "ALL"]) {
    assert.equal(read({ console_changes }).console_changes, "off");
  }
});

/** Somebody else, whole as GitLab gives an author. */
const GRACE = { ...user, ...somebody };
const PIPELINE = `${P}/pipelines/77`;
const FAILED = {
  id: "gid://gitlab/Ci::Pipeline/77",
  jobs: {
    count: 1,
    nodes: [{ id: "gid://gitlab/Ci::Build/5", name: "test", status: "FAILED" }],
  },
  ref: there.source_branch,
  sha: HEAD,
};
const failed = ok({ ...pipeline, id: 77, ref: there.source_branch });

/** Items on which, together, every change is offered. */
const everything = (): readonly (readonly [string, Clicking, string?])[] => {
  const closed = {
    [`${P}/merge_requests/12`]: ok({ ...there, state: "closed" }),
  };
  const auto = {
    [`${P}/merge_requests/12`]: ok({
      ...there,
      merge_when_pipeline_succeeds: true,
    }),
  };
  const theirsToo = {
    [`${P}/issues/3`]: ok({
      ...issue,
      assignees: [user],
      author: GRACE,
      description: "It stops.",
    }),
  };
  return [
    ["open", clicking()],
    [
      "a closed one",
      clicking(detail({ state: "closed" }), { ...SHARED, ...closed }),
    ],
    [
      "one that can wait",
      clicking(
        detail({
          availableAutoMergeStrategies: ["merge_when_checks_pass"],
          detailedMergeStatus: "CI_STILL_RUNNING",
        })
      ),
    ],
    [
      "one that waits",
      clicking(
        detail({
          autoMergeEnabled: true,
          detailedMergeStatus: "CI_STILL_RUNNING",
        }),
        { ...SHARED, ...auto }
      ),
    ],
    [
      "a draft",
      clicking(
        detail({
          detailedMergeStatus: "DRAFT_STATUS",
          draft: true,
          title: "Draft: Fix",
        }),
        {
          ...SHARED,
          [`${P}/merge_requests/12`]: ok({ ...there, title: "Draft: Fix" }),
        }
      ),
    ],
    ["one approved", clicking(detail({ approvedBy: nodes(person("ada")) }))],
    [
      "one whose checks failed",
      clicking(detail({ named: FAILED }), {
        ...SHARED,
        [PIPELINE]: failed,
        [`POST ${PIPELINE}/retry`]: failed,
      }),
    ],
    ["one behind", clicking(detail({ divergedFromTargetBranch: true }))],
    ["an issue", clicking(issueAs(), { ...SHARED, ...theirsToo }), ISSUE],
    [
      "a closed issue",
      clicking(issueAs({ state: "closed" }), {
        ...SHARED,
        [`${P}/issues/3`]: ok({
          ...issue,
          author: GRACE,
          description: "It stops.",
          state: "closed",
        }),
      }),
      ISSUE,
    ],
  ];
};

test("turned on, every change that needed an approval is a click, and goes through as the page sends it", async () => {
  const offered = new Set<string>();
  const quiet = new Set<string>();
  for (const [name, gitlab, id] of everything()) {
    // oxlint-disable-next-line no-await-in-loop -- one item after another, for a readable failure.
    const { all } = await readAs(gitlab, id);
    assert.ok(
      all.every(({ blocked }) => blocked?.name !== "needs_approval"),
      name
    );
    for (const action of all.filter(
      (one) => isClick(one) && one.blocked === undefined
    )) {
      offered.add(doing(action));
      // Pressed on one of its own: some of them can only be done once.
      const before = wrote(gitlab).length;
      // These two have a test of their own.
      const isOnce = /^mr_(?:stop_auto_merge|update_branch)$/u;
      if (!isOnce.test(doing(action))) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await pressEach(gitlab, action);
        if (wrote(gitlab).length === before) {
          quiet.add(doing(action));
        }
      }
    }
  }
  assert.deepEqual([...offered].toSorted(), [...DOES]);
  // Whoever is chosen here has it already, and there is no milestone to take off.
  const already = /_(?:assignees|milestone|reviewers)$/u;
  assert.deepEqual(
    [...quiet].filter((does) => !already.test(does)),
    []
  );
});

test("its branch is updated by a click, which gives it new commits", async () => {
  const gitlab = clicking(detail({ divergedFromTargetBranch: true }));
  const { all } = await readAs(gitlab);
  const update = all.find((one) => doing(one) === "mr_update_branch");
  assert.ok(update !== undefined);
  await pressEach(gitlab, update);
  assert.deepEqual(
    wrote(gitlab).map(({ path }) => path.split("/").at(-1)),
    ["rebase"]
  );
});

test("what has no way back, or reaches colleagues at once, is asked about once more", async () => {
  const asks = new Map<string, boolean>();
  for (const [, gitlab, id] of everything()) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const { all } = await readAs(gitlab, id);
    for (const action of all.filter(isClick)) {
      asks.set(doing(action), action.asks || asks.get(doing(action)) === true);
    }
  }
  for (const does of [
    "delete_comment",
    "issue_close",
    "mr_auto_merge",
    "mr_close",
    "mr_merge",
    "mr_ready",
    "mr_reopen",
    "mr_rerun",
    "mr_stop_auto_merge",
    "mr_update_branch",
  ]) {
    assert.equal(asks.get(does), true, does);
  }
  for (const does of [
    "mr_comment",
    "mr_labels",
    "issue_comment",
    "issue_reopen",
  ]) {
    assert.equal(asks.get(does), false, does);
  }
});

const isSet = {
  [`${P}/merge_requests/12`]: ok({
    ...there,
    merge_when_pipeline_succeeds: true,
  }),
};
const offeredOn = async (gitlab: Clicking, does: string, id?: string) => {
  const { all } = await readAs(gitlab, id);
  const found = all.filter((one) => doing(one) === does);
  assert.ok(found.length > 0, does);
  return found;
};
const alsoOn = async (gitlab: Clicking, does: string, id?: string) => {
  const [first] = await offeredOn(gitlab, does, id);
  return (first?.also ?? []).join("\n");
};

test("a new title or text asks once more while it can set off the merge, and says so", async () => {
  for (const [auto, said] of [
    [true, /^It is set to merge by itself, and this can set that off/u],
    [null, /^GitLab does not say whether it is set to merge by itself/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const edits = await offeredOn(
      clicking(detail({ autoMergeEnabled: auto })),
      "mr_edit"
    );
    assert.equal(edits.length, 2);
    for (const { also, asks } of edits) {
      assert.equal(asks, true);
      assert.match(also?.[0] ?? "", said);
    }
  }
  for (const { also, asks } of await offeredOn(clicking(), "mr_edit")) {
    assert.deepEqual([asks, also], [false, undefined]);
  }
});

const EDIT = {
  do: "mr_edit",
  fixed: { ...CALL.fixed, auto_merge_shown: "not_set" },
} as const satisfies typeof changeItem.input.Type;

test.each([
  "Draft: x",
  "draft:x",
  "DRAFT: x",
  "[Draft] x",
  "(draft) x",
  " Draft: x",
])("the title %j makes no draft of it", async (title) => {
  const failure = await refusedAs(clicking(), "invalid", { ...EDIT, title });
  assert.match(failure.said, /a button of its own/u);
});

test("a new title takes no draft's mark away, and one that keeps it goes through", async () => {
  const titled = "Draft: Fix";
  const gitlab = clicking(detail({ draft: true, title: titled }), {
    ...SHARED,
    [`${P}/merge_requests/12`]: ok({ ...there, title: titled }),
  });
  const fixed = { ...EDIT.fixed, title_now: titled };
  await refusedAs(gitlab, "invalid", { ...EDIT, fixed, title: "Fix" });
  const kept = await gitlab.run(
    call(changeItem, { ...EDIT, fixed, title: "[Draft] Fix it" })
  );
  assert.equal(kept._tag, "Success", JSON.stringify(kept));
});

test("making it ready and opening it again always ask once more, and say what may follow", async () => {
  const draft = clicking(
    detail({
      detailedMergeStatus: "DRAFT_STATUS",
      draft: true,
      title: "Draft: Fix",
    })
  );
  const [ready] = await offeredOn(draft, "mr_ready");
  assert.equal(ready?.asks, true);
  assert.match(
    (ready.also ?? []).join("\n"),
    /start a pipeline, which may deploy/u
  );
  const [reopen] = await offeredOn(
    clicking(detail({ state: "closed" })),
    "mr_reopen"
  );
  assert.equal(reopen?.asks, true);
  assert.match(
    (reopen.also ?? []).join("\n"),
    /^Removes its approvals\nCan start a pipeline, which may deploy/u
  );
});

/** What each of them needs beside whether it was shown as set to merge by itself. */
const SETS_OFF = [
  ["mr_approve", { sha: HEAD }],
  ["mr_edit", { title: "Fix it well" }],
  ["mr_ready", { draft: false }],
  [
    "mr_resolve",
    {
      discussion_id: "6a9c",
      resolve: true,
      thread_author: "ada",
      thread_starts_with: "Why this?",
    },
  ],
  ["mr_review", { approve: true, sha: HEAD }],
] as const;

test.each(SETS_OFF)(
  "%s does nothing when it is set to merge by itself and was not shown so",
  async (does, more) => {
    const unsaid = {
      [`${P}/merge_requests/12`]: ok({
        ...there,
        merge_when_pipeline_succeeds: null,
      }),
    };
    const asked = (shown?: string) => ({
      do: does,
      fixed: {
        ...CALL.fixed,
        ...more,
        ...(shown !== undefined && { auto_merge_shown: shown }),
      },
    });
    const by = clicking(detail(), { ...SHARED, ...isSet });
    const failure = await refusedAs(by, "changed", asked("not_set"));
    assert.match(failure.said, /set to merge by itself by now/u);
    // GitLab not saying it now counts as if it were.
    await refusedAs(
      clicking(detail(), { ...SHARED, ...unsaid }),
      "changed",
      asked("not_set")
    );
    // Nor when it was shown as set and no longer is, or when the call says nothing of it.
    await refusedAs(clicking(), "changed", asked("set"));
    await refusedAs(clicking(), "changed", asked());
    await refusedAs(clicking(), "changed", asked("maybe"));
  }
);

test("what was shown goes along with each change it is about, and with no other", async () => {
  for (const [auto, shown] of [
    [false, "not_set"],
    [true, "set"],
    [null, "unknown"],
  ] as const) {
    const gitlab = clicking(detail({ autoMergeEnabled: auto }));
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const { all } = await readAs(gitlab);
    for (const action of all.filter(isClick)) {
      const { auto_merge_shown: said } = fieldsIn(action.input.fixed);
      const isAbout = SETS_OFF.some(([does]) => does === doing(action));
      assert.equal(said, isAbout ? shown : undefined, doing(action));
    }
  }
});

test("where GitLab never said it, the person was warned, and the approval goes through", async () => {
  const gitlab = clicking(detail({ autoMergeEnabled: null }));
  const [approve] = await offeredOn(gitlab, "mr_approve");
  assert.ok(approve?.asks === true && approve.also !== undefined);
  await pressEach(gitlab, approve);
  assert.equal(wrote(gitlab).length, 1);
});

test("a review without an approval, and a thread opened again, need not know it", async () => {
  const gitlab = clicking(detail(), { ...SHARED, ...isSet });
  for (const input of [
    { body: "Fine.", do: "mr_review", fixed: CALL.fixed },
    {
      do: "mr_resolve",
      fixed: { ...CALL.fixed, ...SETS_OFF[3][1], resolve: false },
    },
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const result = await gitlab.run(call(changeItem, input));
    assert.ok(
      result._tag === "Success" || !(result.failure instanceof ChangeRefused),
      JSON.stringify(result)
    );
  }
});

test("leaving a merge train, a rerun, a deleted comment and a merge say what goes with them", async () => {
  const waits = clicking(
    detail({ autoMergeEnabled: true, detailedMergeStatus: "CI_STILL_RUNNING" }),
    { ...SHARED, ...isSet }
  );
  const [stop] = await offeredOn(waits, "mr_stop_auto_merge");
  assert.equal(stop?.asks, true);
  assert.match(
    (stop.also ?? []).join("\n"),
    /leaves the train: its pipeline there is cancelled, and those behind it start new ones/u
  );
  await pressEach(waits, stop);
  assert.equal(wrote(waits).length, 1);
  assert.match(
    await alsoOn(clicking(detail({ named: FAILED })), "mr_rerun"),
    /may deploy/u
  );
  assert.match(
    await alsoOn(clicking(), "delete_comment"),
    /no longer holds up the merge/u
  );
  const onIssue = await alsoOn(clicking(issueAs()), "delete_comment", ISSUE);
  assert.match(onIssue, /gone for good/u);
  assert.ok(!onIssue.includes("merge"));
});

test("a merge says that it may squash only where GitLab does not say whether it does", async () => {
  const unsaid = await alsoOn(
    clicking(detail({ squashOnMerge: null })),
    "mr_merge"
  );
  assert.match(unsaid, /does not say whether it squashes/u);
  const said = await alsoOn(clicking(), "mr_merge");
  assert.ok(!said.includes("squashes"));
  for (const line of [/may deploy/u, /Other merge requests/u]) {
    assert.match(said, line);
  }
  const up = clicking(detail(), {
    ...SHARED,
    [`${P}/environments`]: ok([{ id: 4, name: "production" }]),
  });
  assert.match(
    await alsoOn(up, "mr_merge"),
    /^Can deploy to production,[^]*Stops the environments of its branch/u
  );
});

test("closing it, rebasing it and giving it to somebody say what goes with them", async () => {
  assert.match(
    await alsoOn(clicking(), "mr_close"),
    /Stops its environments.*\nCancels its merge/u
  );
  assert.match(
    await alsoOn(
      clicking(detail({ divergedFromTargetBranch: true })),
      "mr_update_branch"
    ),
    /Cancels its merge.*may undo its approvals\nCan start a pipeline/u
  );
  assert.match(await alsoOn(clicking(), "mr_assignees"), /only the first/u);
  assert.match(await alsoOn(clicking(), "mr_labels"), /takes the place/u);
  assert.match(
    await alsoOn(
      clicking(issueAs({ confidential: true })),
      "issue_assignees",
      ISSUE
    ),
    /^The issue is confidential, and whoever is assigned can read it/u
  );
});

/** The same thread on a line of the code, as the tab with the files has it. */
const onLine = {
  ...thread,
  notes: {
    nodes: thread.notes.nodes.map((one) => ({
      ...one,
      position: {
        diffRefs: { headSha: headOf(2) },
        filePath: "src/a.ts",
        newLine: 3,
        newPath: "src/a.ts",
        oldLine: null,
        oldPath: "src/a.ts",
      },
    })),
  },
};
const threadsOf = async (clicks: ClicksChange) => {
  const gitlab = theirs(detail(), SHARED, onLine, {
    caller: { worker: PAGE },
    clicks,
  });
  const result = await gitlab.run(
    call(itemFiles, { id: "pull_request:gitlab.com/ada/engine#12" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.threads.flatMap(({ can = [] }) => can);
};

test("the threads beside the code are clicks as those in the conversation are", async () => {
  const off = await threadsOf("off");
  assert.ok(off.length > 0 && !off.some(isClick));
  const on = await threadsOf("all");
  assert.deepEqual(on.map(doing), [
    "mr_reply",
    "mr_resolve",
    "edit_comment",
    "delete_comment",
  ]);
  assert.ok(on.every(({ blocked }) => blocked === undefined));
});

test("a project that is no path is on no line of the log", async () => {
  const gitlab = clicking();
  await refusedAs(gitlab, "invalid", {
    ...CALL,
    fixed: { ...CALL.fixed, project: SECRET },
  });
  assert.ok(!eventText(gitlab.events).includes(SECRET));
});

test("a pipeline of another branch than the one shown is not run again", async () => {
  const gitlab = clicking(detail(), { ...SHARED, [PIPELINE]: failed });
  const failure = await failing(gitlab, {
    do: "mr_rerun",
    fixed: { pipeline_id: 77, project: "ada/engine", ref: "another" },
  });
  assert.ok(failure instanceof NotWhatWasApproved, String(failure));
  assert.deepEqual(wrote(gitlab), []);
});

test.each(["mr_merge", "mr_auto_merge", "mr_approve"] as const)(
  "%s names the commit that was shown, and without one nothing happens",
  async (does) => {
    const failure = await refusedAs(clicking(), "invalid", {
      do: does,
      fixed: {
        ...CALL.fixed,
        ...(does === "mr_auto_merge" && { when_pipeline_succeeds: true }),
      },
    });
    assert.match(failure.said, /needs sha/u);
  }
);

test("a merge of a commit that is no longer the newest fails, and says so", async () => {
  const gitlab = clicking(detail(), {
    ...SHARED,
    [`PUT ${P}/merge_requests/12/merge`]: {
      body: { message: "409 SHA does not match HEAD of source branch" },
      status: 409,
    },
  });
  const { all } = await readAs(gitlab);
  const merge = all.find((one) => doing(one) === "mr_merge");
  assert.ok(merge !== undefined);
  const fixed = fieldsIn(merge.input.fixed);
  assert.equal(fixed.sha, HEAD);
  const failure = await failing(gitlab, {
    do: "mr_merge",
    fixed,
    remove_source_branch: false,
    squash: false,
  });
  // The same failure as of the function that asks.
  assert.ok(!(failure instanceof ChangeRefused), String(failure));
  assert.deepEqual(
    wrote(gitlab).map(({ body }) => fieldsIn(body).sha),
    [HEAD]
  );
  assert.match(eventText(gitlab.events), /"change":\{[^}]*"failed"/u);
});

test("a rebase of a commit that is no longer the newest does nothing", async () => {
  const gitlab = clicking(detail({ divergedFromTargetBranch: true }), {
    ...SHARED,
    [`${P}/merge_requests/12`]: ok({ ...there, sha: headOf(3) }),
  });
  const failure = await failing(gitlab, {
    do: "mr_update_branch",
    fixed: { ...CALL.fixed, sha: HEAD },
  });
  assert.ok(failure instanceof NotDone);
  assert.equal(failure.code, "head_moved");
  assert.deepEqual(wrote(gitlab), []);
  assert.match(eventText(gitlab.events), /"code":"head_moved"/u);
});

test("what is filled in never counts over what is fixed", async () => {
  const gitlab = clicking();
  const result = await gitlab.run(
    call(changeItem, {
      ...CALL,
      iid: 99,
      project: "acme/other",
      title_now: "Another",
    })
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  const [comment] = wrote(gitlab);
  assert.match(comment?.path ?? "", /ada%2Fengine\/merge_requests\/12\//u);
});

test("a field called do or fixed can't be filled in: the page's own come last", async () => {
  const gitlab = clicking();
  const { all } = await readAs(gitlab);
  const comment = all.find((one) => doing(one) === "mr_comment");
  assert.ok(comment !== undefined);
  // What the page sends: what was typed, then the action's input over it.
  const typed = { body: "Done.", do: "mr_merge", fixed: { iid: 99 } };
  assert.deepEqual(
    { ...typed, ...comment.input },
    { body: "Done.", ...comment.input }
  );
});

test.each([
  ["mr_labels", { state: "close" }, "state"],
  ["mr_edit", { target_branch: "main", title: "x" }, "target_branch"],
  [
    "mr_merge",
    { sha: HEAD, when_pipeline_succeeds: true },
    "when_pipeline_succeeds",
  ],
  ["mr_comment", { approve: true, body: "x" }, "approve"],
  ["mr_unapprove", { revoke: true, sha: HEAD }, "sha"],
] as const)("%s does no more than it is called", async (does, more, field) => {
  const gitlab = clicking();
  const failure = await refusedAs(gitlab, "invalid", {
    do: does,
    fixed: CALL.fixed,
    ...more,
  });
  assert.ok(failure.said.includes(field), failure.said);
});

test.each([
  ["mr_close", { state: "reopen" }],
  ["mr_reopen", { state: "close" }],
  ["mr_ready", { draft: true }],
  ["mr_unapprove", {}],
  ["mr_auto_merge", { sha: HEAD }],
] as const)("%s is held to what it says", async (does, more) => {
  await refusedAs(clicking(), "invalid", {
    do: does,
    fixed: { ...CALL.fixed, ...more },
  });
});

test("a change that is on no list is refused before anything is looked at", async () => {
  const gitlab = clicking();
  for (const does of ["mr_delete", "gitlab::api", "", "constructor"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    const failure = await failing(gitlab, {
      ...CALL,
      // @ts-expect-error -- none of the changes there are.
      do: does,
    });
    assert.ok(failure instanceof CallFailed);
    assert.equal(failure.code, "invalid_input");
  }
  assert.deepEqual(gitlab.sent, []);
});

test("a text longer than a person asked about it could be shown goes through", async () => {
  const gitlab = clicking();
  const body = "word ".repeat(4000).trim();
  const result = await gitlab.run(call(changeItem, { ...CALL, body }));
  assert.equal(result._tag, "Success", JSON.stringify(result));
});

test("a line GitLab would carry out is refused, as by the function that asks", async () => {
  await refusedAs(clicking(), "invalid", { ...CALL, body: "Fine.\n/merge" });
});

test.each([
  "harness",
  "mcp-apps",
  "approval-gate",
  "mcp-server",
  "jira",
  "iii-cli:call",
  "browsers",
  "browser",
  "",
])("the worker %j is refused", async (caller) => {
  const gitlab = clicking(detail(), SHARED, { caller });
  const failure = await failing(gitlab, CALL);
  assert.ok(failure instanceof CallFailed, String(failure));
  assert.equal(failure.code, "denied");
  assert.deepEqual(gitlab.sent, []);
});

test("a tab without a name of its own, and the worker itself, are refused", async () => {
  for (const caller of ["browser:", "test-worker"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await refusedAs(clicking(detail(), SHARED, { caller }), "forbidden");
  }
});

test.each([
  { __harness_session: "s_1" },
  { __approval_session: "out_1" },
  { session_id: "s_1" },
  { anything: true },
])("a page's call with %j is refused", async (metadata) => {
  await refusedAs(clicking(), "forbidden", CALL, { metadata });
});

test("a call that comes through an observer is refused", async () => {
  await refusedAs(clicking(), "forbidden", CALL, {
    metadata: { __test_observer: "obs-1" },
  });
});

test.each(["unanswered", "elsewhere", "unidentified"] as const)(
  "a page the engine calls %s is refused",
  async (recognised) => {
    const gitlab = theirs(detail(), SHARED, thread, {
      caller: { recognised, worker: PAGE },
      clicks: "all",
    });
    const result = await gitlab.run(call(changeItem, CALL));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed,
      JSON.stringify(result)
    );
    assert.equal(
      result.failure.code,
      recognised === "unanswered" ? "caller_unanswered" : "denied"
    );
    assert.deepEqual(gitlab.sent, []);
  }
);

test("a call nobody made is refused", async () => {
  const gitlab = theirs(detail(), SHARED, thread, { clicks: "all" });
  const result = await gitlab.run(call(changeItem, CALL));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(gitlab.sent, []);
});

test("one line says what was done, where and how it ended, and nothing that was written", async () => {
  const gitlab = clicking();
  const words = { ...CALL, fixed: { ...CALL.fixed, project: "ada/engine" } };
  await gitlab.run(call(changeItem, words));
  const lines = gitlab.events.flatMap((event) =>
    "change" in event ? [event.change] : []
  );
  assert.deepEqual(lines, [
    { do: "mr_comment", iid: 12, project: "ada/engine" },
  ]);
  const text = eventText(gitlab.events);
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes(there.title));
  // Somebody's words in the place of a project's path are not kept either.
  await failing(gitlab, {
    ...CALL,
    fixed: { ...CALL.fixed, project: `${SECRET} and more` },
  });
  assert.ok(!eventText(gitlab.events).includes(SECRET));
});
