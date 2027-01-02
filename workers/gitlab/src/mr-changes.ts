// Merge requests opened, changed, merged and reviewed. Each is two functions: one
// looks first and runs only where it concerns nobody else (own.ts), the other once the person
// approved exactly this call. Either way the merge request has to be called what the call says.
import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { checksOf } from "./checks.ts";
import {
  approveMr,
  approveMrAny,
  commentMr,
  commentMrAny,
  createMr,
  createMrAny,
  Discussion,
  editMr,
  editMrAny,
  LineNotPlaced,
  mergeMr,
  mergeMrAny,
  MergeRequest,
  Project,
  replyMr,
  replyMrAny,
} from "./contracts.ts";
import { placeIn } from "./contracts/on-line.ts";
import { environmentsUp, Merges, startsBy } from "./deploys.ts";
import { edit } from "./editing.ts";
import { newTitle } from "./follows.ts";
import { pinnedTo, versionDuring } from "./heads.ts";
import type { Pinned } from "./heads.ts";
import {
  afterComment,
  heldTo,
  idsOf,
  isMr,
  isThread,
  mayRebase,
  milestoneId,
  MrText,
  squashesAs,
} from "./held.ts";
import { filesOf, isAddedAt, positionOf } from "./line-place.ts";
import { cleanMessages } from "./merge-messages.ts";
import { branchAt, startsNothing } from "./no-pipeline.ts";
import { alone, asOneMerge } from "./one-at-a-time.ts";
import { editsAlone } from "./own-edit.ts";
import { mergesAlone } from "./own-merge.ts";
import { inOwn, leavesOut, mergesNothing, namesNobody } from "./own.ts";
import { NewThread, placeOf, sayingWhatIsThere } from "./posted.ts";
import {
  mergedBefore,
  Merging,
  outcomeOf,
  sayingWhichIsOpen,
  sayingWhy,
} from "./refusals.ts";
import { removesCredits } from "./repository-settings.ts";
import {
  below,
  change,
  get,
  joined,
  mrAt,
  projectAt,
  write,
} from "./requests.ts";
import { note } from "./service.ts";

const opening = ({
  account,
  assignees,
  labels,
  project,
  // Said and sent both ways: left out, GitLab would follow the project's own setting.
  remove_source_branch = false,
  reviewers,
  squash,
  target_branch,
  ...fields
}: typeof createMr.input.Type) =>
  Effect.gen(function* create() {
    yield* note({ project });
    const assignee_ids = yield* idsOf(account, assignees);
    const reviewer_ids = yield* idsOf(account, reviewers);
    // GitLab needs a target; the project's default branch is what its page offers. The project is
    // said too, so that from a fork it never goes to the one it was forked from.
    const there = yield* get(account, projectAt(project), Project);
    // Whether it squashes one that asks for it is seen only when it is merged, which asks again.
    if (squash === false) {
      yield* squashesAs(false, there);
    }
    const target = target_branch ?? there.default_branch ?? undefined;
    const created = yield* write(
      account,
      "POST",
      below(projectAt(project), "/merge_requests"),
      MergeRequest,
      {
        ...fields,
        assignee_ids,
        labels: joined(labels),
        remove_source_branch,
        reviewer_ids,
        squash,
        target_branch: target,
        target_project_id: there.id,
      }
    ).pipe(
      sayingWhichIsOpen({
        account,
        id: there.id,
        source_branch: fields.source_branch,
        target_branch: target,
      })
    );
    yield* note({ iid: created.iid });
    return created;
  });

export const createMrLive = implement(createMr, (input) =>
  inOwn(
    createMrAny,
    input,
    ...startsNothing(({ place }) =>
      Effect.succeed([
        branchAt(input.source_branch),
        branchAt(input.target_branch ?? place.default_branch ?? ""),
      ])
    ),
    leavesOut(
      input.remove_source_branch === true,
      "it deletes a branch once merged"
    ),
    namesNobody(
      [input.title, input.description],
      input.assignees,
      input.reviewers
    )
  ).pipe(Effect.flatMap(opening))
);
export const createMrAnyLive = implement(createMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(createMrAny);
    return yield* opening(input);
  })
);

const editing = (input: typeof editMr.input.Type) =>
  Effect.gen(function* editsMr() {
    const { account, add_labels, assignees, description } = input;
    const { iid, project, remove_labels, reviewers, state } = input;
    const { target_branch, title_now } = input;
    yield* note({ iid, project });
    const { before, lock_version, milestone } = yield* isMr({
      account,
      iid,
      project,
      title_now,
    });
    const body = {
      add_labels: joined(add_labels),
      assignee_ids: yield* idsOf(account, assignees),
      description,
      milestone_id: yield* milestoneId(account, project, input.milestone),
      remove_labels: joined(remove_labels),
      reviewer_ids: yield* idsOf(account, reviewers),
      state_event: state,
      target_branch,
      title: newTitle(input),
    };
    return yield* edit(input, body, {
      before,
      lock_version,
      // It is called something else once this edit gave it another title.
      look: get(account, mrAt(project, iid), MrText),
      milestone,
      write: (fields) =>
        write(account, "PUT", mrAt(project, iid), MergeRequest, { ...fields }),
    });
  });

const editingAlone = (input: typeof editMr.input.Type) =>
  editing(input).pipe(alone(input));

export const editMrLive = implement(editMr, (input) =>
  inOwn(editMrAny, input, ...editsAlone(input)).pipe(
    Effect.flatMap(editing),
    alone(input)
  )
);
export const editMrAnyLive = implement(editMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(editMrAny);
    return yield* editingAlone(input);
  })
);

const willSquash = (
  requested: boolean | undefined,
  onMerge: boolean | null | undefined,
  project: typeof Merges.Type
) =>
  requested === true || onMerge === true || project.squash_option === "always";

const merging = ({
  account,
  checks,
  ci_off = false,
  deploys_to,
  iid,
  into,
  may_rebase = false,
  project,
  remove_source_branch,
  squash,
  title_now,
  when_pipeline_succeeds,
  without_agent_credits,
  ...fields
}: typeof mergeMr.input.Type) =>
  Effect.gen(function* merge() {
    yield* note({ iid, project, when_pipeline_succeeds });
    const {
      before,
      force_remove_source_branch,
      head_pipeline,
      source_project_id,
      squash_on_merge,
    } = yield* isMr({ account, iid, into, project, title_now });
    if (before.state === "merged") {
      // Somebody was quicker: what was asked for is there, and nothing is left to do.
      return { ...before, ...mergedBefore(before.sha, fields.sha) };
    }
    // Told to keep it GitLab does, also where nobody chose when it was opened. One set to delete it is not
    // merged against that.
    yield* heldTo(
      "merge request",
      remove_source_branch || force_remove_source_branch !== true,
      "also_deletes_its_branch"
    );
    // GitLab passes over a merge's own false. What the merge request says here has the project's
    // rule in it, and the target branch's.
    yield* heldTo(
      "merge request",
      squash !== false || squash_on_merge === false,
      "squashes_otherwise"
    );
    const there = yield* get(account, projectAt(project), Merges);
    yield* heldTo("project", mayRebase(there) === may_rebase, "may_rebase");
    const starts = startsBy(there, yield* environmentsUp(account, project));
    yield* heldTo(
      "project",
      (starts.ci_off ?? false) === ci_off &&
        starts.deploys_to?.join("\n") === deploys_to?.join("\n") &&
        starts.deploys_to?.length === deploys_to?.length,
      "other_deploys"
    );
    // It passes over true where the project never squashes, or a rule of the target branch forbids
    // it. The second its API does not tell, so the line says it may be so.
    if (squash === true && squash_on_merge !== true) {
      yield* squashesAs(squash, there);
    }
    // Checks that passed meanwhile are no news anybody has to be asked about again.
    const now = yield* checksOf({
      ...before,
      account,
      head_pipeline,
      project,
      source_project_id,
    });
    yield* heldTo(
      "merge request",
      now === checks || now === "passed",
      "other_checks"
    );
    const squashes = willSquash(squash, squash_on_merge, there);
    const writesMessage = there.merge_method !== "ff" || squashes;
    const clean =
      writesMessage &&
      (without_agent_credits ??
        (yield* removesCredits(before.web_url, there.path_with_namespace)));
    const messages = clean
      ? yield* cleanMessages({
          account,
          iid,
          merge: fields.merge_commit_message,
          project: there,
          sha: before.sha,
          squash: squashes,
          title: title_now,
        })
      : {};
    // Once more with nothing in between: GitLab's merge takes neither the title nor the target.
    yield* isMr({ account, iid, into, project, title_now });
    const answered = yield* write(
      account,
      "PUT",
      below(mrAt(project, iid), "/merge"),
      Merging,
      {
        ...fields,
        ...messages,
        // auto_merge from GitLab 17.11; older instances know only the first name.
        auto_merge: when_pipeline_succeeds,
        merge_when_pipeline_succeeds: when_pipeline_succeeds,
        should_remove_source_branch: remove_source_branch,
        squash,
      }
    ).pipe(
      sayingWhy({ account, iid, project }, { sha: fields.sha, verb: "merge" })
    );
    return {
      ...answered,
      ...outcomeOf(answered, when_pipeline_succeeds === true),
      ...(Object.keys(messages).length > 0 && {
        agent_credits_removed: true as const,
      }),
    };
  });

const mergingAlone = (input: typeof mergeMr.input.Type) =>
  merging(input).pipe(asOneMerge(input));

export const mergeMrLive = implement(mergeMr, (input) =>
  inOwn(mergeMrAny, input, ...mergesAlone(input)).pipe(
    Effect.flatMap(merging),
    asOneMerge(input)
  )
);
export const mergeMrAnyLive = implement(mergeMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(mergeMrAny);
    return yield* mergingAlone(input);
  })
);

const approving = ({ revoke, sha, ...mr }: typeof approveMr.input.Type) =>
  Effect.gen(function* approve() {
    const { account, iid, project } = mr;
    yield* note({ iid, project, revoke, seen: sha });
    yield* isMr(mr);
    const send = (verb: "approve" | "unapprove") =>
      change({
        account,
        body: revoke === true ? undefined : given({ sha }),
        method: "POST",
        ...below(mrAt(project, iid), "/{verb}", { verb }),
      });
    if (revoke === true) {
      yield* send("unapprove");
      return { approved: false };
    }
    const sent = send("approve").pipe(sayingWhy(mr, { sha, verb: "approve" }));
    if (sha !== undefined) {
      // GitLab approves only while this is the head.
      yield* sent;
      return { approved: true, sha };
    }
    const { met } = yield* versionDuring(mr, sent);
    return met === undefined
      ? { approved: true }
      : { approved: true, sha: met.sha };
  });

export const approveMrLive = implement(approveMr, (input) =>
  inOwn(approveMrAny, input, mergesNothing(input.iid)).pipe(
    Effect.flatMap(approving)
  )
);
export const approveMrAnyLive = implement(approveMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(approveMrAny);
    return yield* approving(input);
  })
);

const commenting = ({ body, on, ...fields }: typeof commentMr.input.Type) =>
  Effect.gen(function* comment() {
    const { line, old_line, old_path, path, sha, start, version, ...mr } = {
      ...fields,
      ...placeIn(on),
    };
    const { account, iid, project } = mr;
    yield* note({
      iid,
      on_line: path !== undefined,
      project,
      seen: sha,
      version,
    });
    const { diff_refs } = yield* isMr(mr);
    const read = given({ sha, version });
    const isRead = Object.keys(read).length > 0;
    let pinned: Pinned | undefined;
    if (path !== undefined && isRead) {
      const isAdded = isAddedAt({ old_line, start });
      pinned = yield* pinnedTo(mr, { isAdded, sha, version });
    } else if (path !== undefined) {
      if (diff_refs === undefined || diff_refs === null) {
        return yield* new UnexpectedAnswer({
          reason: "the merge request has no diff to comment on a line of",
          service: "GitLab",
        });
      }
      const newest = diff_refs.head_sha;
      pinned = { isNewest: true, newest, refs: diff_refs };
    }
    // A comment on a line names the versions of the diff it was written against. On one line GitLab looks
    // itself whether that diff has it; several take its line codes.
    const files =
      start === undefined || pinned === undefined
        ? undefined
        : yield* filesOf(mr, pinned);
    const position =
      path === undefined || pinned === undefined
        ? undefined
        : yield* positionOf(
            { line, old_line, old_path, path, sha, start, version },
            pinned,
            files
          );
    const discussion = yield* write(
      account,
      "POST",
      below(mrAt(project, iid), "/discussions"),
      NewThread,
      { body, position }
    ).pipe(
      sayingWhatIsThere(mr, body, path),
      Effect.mapError((failure) =>
        isRead && failure instanceof ServiceRefused && failure.status === 400
          ? new LineNotPlaced({
              ...read,
              head_sha: pinned?.newest ?? null,
              reason: `GitLab did not take it, most likely because that diff does not have the line${line === undefined || old_line === undefined ? ", or because the line is unchanged and needs both line and old_line" : ""}${old_path === undefined ? ", or because the file was renamed and old_path is missing" : ""}, or else because of the comment itself.`,
            })
          : failure
      )
    );
    const [first] = discussion.notes;
    if (first === undefined) {
      return yield* new UnexpectedAnswer({
        reason: "the new thread held no comment",
        service: "GitLab",
      });
    }
    const posted = { discussion_id: discussion.id, note: first };
    return position === undefined || pinned === undefined
      ? posted
      : { ...posted, ...placeOf(first, position, pinned.isNewest) };
  });

export const commentMrLive = implement(commentMr, (input) =>
  inOwn(commentMrAny, input, namesNobody([input.body])).pipe(
    Effect.flatMap(commenting)
  )
);
export const commentMrAnyLive = implement(commentMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(commentMrAny);
    return yield* commenting(input);
  })
);

const replying = ({
  body,
  resolve,
  title_now,
  ...thread
}: typeof replyMr.input.Type) =>
  Effect.gen(function* reply() {
    const { account, discussion_id, iid, project } = thread;
    yield* note({ discussion_id, iid, project, resolve });
    yield* isMr({ account, iid, project, title_now });
    yield* isThread(thread);
    const at = below(mrAt(project, iid), "/discussions/{discussion_id}", {
      discussion_id,
    });
    if (body !== undefined) {
      yield* change({
        account,
        body: { body },
        method: "POST",
        ...below(at, "/notes"),
      });
    }
    const rest =
      resolve === undefined
        ? get(account, at, Discussion)
        : write(account, "PUT", at, Discussion, { resolved: resolve });
    return yield* body === undefined ? rest : afterComment(rest);
  });

export const replyMrLive = implement(replyMr, (input) =>
  inOwn(
    replyMrAny,
    input,
    namesNobody([input.body]),
    mergesNothing(input.iid)
  ).pipe(Effect.flatMap(replying))
);
export const replyMrAnyLive = implement(replyMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(replyMrAny);
    return yield* replying(input);
  })
);

/** What each does after its approval, for the person's own click on a page (items/change.ts). */
export const acts = {
  approve: approving,
  comment: commenting,
  edit: editingAlone,
  merge: mergingAlone,
  reply: replying,
};
