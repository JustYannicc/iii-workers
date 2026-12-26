// The functions that ask first and that a page works on one merge request or issue with, for the table in
// changes.ts: what each is called with, what the person reads, and what goes to GitLab.
import type { Answer, Sent } from "connect/testing";

import * as contracts from "../src/contracts.ts";
import { change } from "./change.ts";
import type { Change } from "./change.ts";
import {
  headOf,
  issue,
  mergeRequest,
  note,
  ok,
  user,
  versionOf,
} from "./fixtures.ts";
import type { Partly } from "./own-world.ts";
import { fileOf, TWENTY } from "./work-world.ts";

const P = "/api/v4/projects/team%2Fengine";
const MR = `${P}/merge_requests/12`;
const onMr = {
  account: "work",
  iid: 12,
  project: "team/engine",
  title_now: "Fix the thing",
};
const onIssue = { ...onMr, iid: 3, title_now: "Broken" };
const HEAD = headOf(2);
const grace = { ...user, id: 8, name: "Grace", username: "grace.hopper" };

/** What GitLab has, the merge request with `more`. */
const having =
  (more: Partly = {}) =>
  ({ path }: Sent): Answer => {
    const there: readonly (readonly [RegExp, unknown])[] = [
      [/^\/api\/v4\/user$/u, user],
      [/^\/api\/v4\/users$/u, [grace]],
      [/^\/api\/v4\/version$/u, { version: "19.8.0-ee" }],
      [/\/notes\/1127$/u, note],
      [/\/versions$/u, [versionOf(3), versionOf(2)]],
      [/\/versions\/2$/u, { diffs: [fileOf(TWENTY)] }],
      [/\/issues\/3$/u, issue],
      [/\/merge_requests\/12$/u, { ...mergeRequest, sha: HEAD, ...more }],
    ];
    return ok(there.find(([at]) => at.test(path))?.[1] ?? {});
  };
/** The same, both called something else. */
const elsewhere = (sent: Sent): Answer =>
  ok({
    ...(sent.path.includes("/issues/") ? issue : mergeRequest),
    title: "Other",
  });

const REBASING =
  "include_diverged_commits_count=true&include_rebase_in_progress=true";

export const workChanges: readonly Change[] = [
  change({
    answers: { status: "success" },
    contract: contracts.stopAutoMergeAny,
    describe: contracts.describeStopAutoMergeAny,
    expected: {
      bodies: [undefined],
      line: 'Stop GitLab MR !12 "Fix the thing" of team/engine from merging by itself. If in a merge train, it leaves: its pipeline there is cancelled, those behind it start new ones. May deploy, use paid CI. Tells followers. As account "work"',
      paths: [
        `GET ${MR}`,
        `POST ${MR}/cancel_merge_when_pipeline_succeeds`,
        `GET ${MR}`,
      ],
    },
    has: having({ merge_when_pipeline_succeeds: true }),
    input: onMr,
    other: elsewhere,
  }),
  change({
    after: having({ sha: headOf(3) }),
    answers: { rebase_in_progress: true },
    contract: contracts.rebaseMrAny,
    describe: contracts.describeRebaseMrAny,
    expected: {
      bodies: [undefined],
      line: 'Rebase MR !12 "Fix the thing" of team/engine at 2222222. Rewrites its branch, cancels a set merge, maybe reviews. Runs even a fork\'s code with project secrets. Tells followers. A set merge may follow. May deploy, use paid CI, stop old CI. As "work"',
      paths: [
        `GET ${MR}?${REBASING}`,
        `PUT ${MR}/rebase`,
        `GET ${MR}?${REBASING}`,
      ],
    },
    has: having(),
    input: { ...onMr, sha: HEAD },
    other: elsewhere,
  }),
  change({
    answers: { id: 5 },
    contract: contracts.reviewMrAny,
    describe: contracts.describeReviewMrAny,
    expected: {
      bodies: [
        { note: "Fine, cc @ada" },
        {
          note: "Why this?",
          position: {
            base_sha: "base2",
            head_sha: HEAD,
            new_line: 18,
            new_path: "src/a.ts",
            old_path: "src/a.ts",
            position_type: "text",
            start_sha: "start2",
          },
        },
        { ids: [5, 5] },
        { sha: HEAD },
      ],
      line: 'Review MR !12 "Fix the thing" of GitLab team/engine, APPROVE it at "2222222", saying "Fine, cc @ada", commenting "Why this?" at src/a.ts line 18, diff at "2222222" version 2. MAY MERGE, MAY DEPLOY, PAID CI, TELLS @ada, FOLLOWERS. As "work"',
      paths: [
        `GET ${MR}`,
        `GET ${MR}/versions?page=1&per_page=100`,
        `GET ${MR}/versions/2`,
        `POST ${MR}/draft_notes`,
        `POST ${MR}/draft_notes`,
        "GET /api/v4/version",
        `POST ${MR}/draft_notes/bulk_publish`,
        `POST ${MR}/approve`,
      ],
    },
    has: having(),
    input: {
      ...onMr,
      approve: true,
      body: "Fine, cc @ada",
      comments: [
        {
          body: "Why this?",
          on: { head_sha: HEAD, new_line: 18, path: "src/a.ts", version: "2" },
        },
      ],
      sha: HEAD,
    },
    needsWhole: true,
    other: elsewhere,
  }),
  change({
    answers: note,
    contract: contracts.editCommentAny,
    describe: contracts.describeEditCommentAny,
    expected: {
      bodies: [{ body: "Seen by @ada" }],
      line: 'Change the comment "Looks good" (1127) on GitLab MR !12 "Fix the thing" of team/engine to "Seen by @ada". Tells @ada. As account "work"',
      paths: [
        `GET ${MR}`,
        `GET ${MR}/notes/1127`,
        "GET /api/v4/user",
        `PUT ${MR}/notes/1127`,
      ],
    },
    has: having(),
    input: {
      ...onMr,
      body: "Seen by @ada",
      comment_id: 1127,
      kind: "merge_request",
      was: "Looks good",
    },
    other: elsewhere,
  }),
  change({
    answers: null,
    contract: contracts.deleteComment,
    describe: contracts.describeDeleteComment,
    expected: {
      bodies: [undefined],
      line: 'Delete the comment "Looks good" (1127) on GitLab issue #3 "Broken" of team/engine. It is gone for good, for everyone. As account "work"',
      paths: [
        `GET ${P}/issues/3`,
        `GET ${P}/issues/3/notes/1127`,
        "GET /api/v4/user",
        `DELETE ${P}/issues/3/notes/1127`,
      ],
    },
    has: having(),
    input: {
      ...onIssue,
      comment_id: 1127,
      kind: "issue",
      was: "Looks good",
    },
    other: elsewhere,
  }),
  // One person more and one less, as the whole lists GitLab takes, and a description over the one read.
  change({
    answers: mergeRequest,
    contract: contracts.editMrAny,
    describe: contracts.describeEditMrAny,
    expected: {
      bodies: [
        {
          assignee_ids: [],
          description: "New",
          lock_version: 4,
          reviewer_ids: [8],
          title: "Draft: Fix the thing",
        },
      ],
      line: 'Change team/engine!12 "Fix the thing": make it a draft, unassign @ada, ask @grace.hopper for a review, description "New", before "Fixes the thing.". A DRAFT THEN, CANNOT MERGE, FREE KEEPS FIRST, TELLS FOLLOWERS. As work',
      paths: [
        `GET ${MR}`,
        "GET /api/v4/users?username=grace.hopper",
        `GET ${MR}`,
        `PUT ${MR}`,
        `GET ${MR}`,
      ],
    },
    has: having({ lock_version: 4 }),
    input: {
      ...onMr,
      add_reviewers: ["grace.hopper"],
      description: "New",
      draft: true,
      remove_assignees: ["ada"],
      was: "Fixes the thing.",
    },
    other: elsewhere,
  }),
  change({
    answers: issue,
    contract: contracts.editIssueAny,
    describe: contracts.describeEditIssueAny,
    expected: {
      bodies: [{ assignee_ids: [8], description: "New" }],
      line: 'Change GitLab issue #3 "Broken" of team/engine: assign @grace.hopper, description "New", before "". GitLab Free keeps only the first of several people. If confidential, who is assigned can read it. Tells @grace.hopper, followers. As account "work"',
      paths: [
        `GET ${P}/issues/3`,
        "GET /api/v4/users?username=grace.hopper",
        `GET ${P}/issues/3`,
        `PUT ${P}/issues/3`,
        `GET ${P}/issues/3`,
      ],
    },
    has: having(),
    input: {
      ...onIssue,
      add_assignees: ["grace.hopper"],
      description: "New",
      was: "",
    },
    other: elsewhere,
  }),
];
