// Merge requests opened, changed, merged and reviewed: once the person approved exactly this call,
// and the merge request is the one they read about.
import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  approveMr,
  commentMr,
  createMr,
  Discussion,
  editMr,
  LineNotPlaced,
  mergeMr,
  MergeRequest,
  Project,
  replyMr,
} from "./contracts.ts";
import { pinnedTo, versionDuring } from "./heads.ts";
import type { Pinned } from "./heads.ts";
import { heldTo, idsOf, isMr, isThread, squashesAs } from "./held.ts";
import { NewThread, placeOf, sayingWhatIsThere } from "./posted.ts";
import { Merging, outcomeOf, sayingWhy } from "./refusals.ts";
import {
  below,
  get,
  givenKeys,
  joined,
  mrAt,
  projectAt,
  write,
} from "./requests.ts";
import { note, service } from "./service.ts";

export const createMrLive = implement(
  createMr,
  ({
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
  }) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createMr);
      yield* note({ project });
      const assignee_ids = yield* idsOf(account, assignees);
      const reviewer_ids = yield* idsOf(account, reviewers);
      const there =
        target_branch === undefined || squash === false
          ? yield* get(account, projectAt(project), Project)
          : undefined;
      // Whether it squashes one that asks for it is seen only when it is merged, which asks again.
      if (squash === false && there !== undefined) {
        yield* squashesAs(false, there);
      }
      // GitLab needs a target; the project's default branch is what its page offers.
      const target = target_branch ?? there?.default_branch ?? undefined;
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
        }
      );
      yield* note({ iid: created.iid });
      return created;
    })
);

export const editMrLive = implement(
  editMr,
  ({
    account,
    add_labels,
    assignees,
    iid,
    project,
    remove_labels,
    reviewers,
    state,
    title_now,
    ...fields
  }) =>
    Effect.gen(function* edit() {
      yield* requirePersonApproval(editMr);
      yield* note({ iid, project });
      const { before } = yield* isMr({ account, iid, project, title_now });
      const body = {
        ...fields,
        add_labels: joined(add_labels),
        assignee_ids: yield* idsOf(account, assignees),
        remove_labels: joined(remove_labels),
        reviewer_ids: yield* idsOf(account, reviewers),
        state_event: state,
      };
      // Which fields changed, never what they were changed to.
      yield* note({ changed: givenKeys(body) });
      const after = yield* write(
        account,
        "PUT",
        mrAt(project, iid),
        MergeRequest,
        body
      );
      return { ...after, before };
    })
);

export const mergeMrLive = implement(
  mergeMr,
  ({
    account,
    iid,
    into,
    project,
    remove_source_branch,
    squash,
    title_now,
    when_pipeline_succeeds,
    ...fields
  }) =>
    Effect.gen(function* merge() {
      yield* requirePersonApproval(mergeMr);
      yield* note({ iid, project, when_pipeline_succeeds });
      const { force_remove_source_branch, squash_on_merge } = yield* isMr({
        account,
        iid,
        into,
        project,
        title_now,
      });
      // GitLab deletes the branch when the merge or the merge request says so.
      yield* heldTo(
        "merge request",
        remove_source_branch || force_remove_source_branch === false,
        "also_deletes_its_branch"
      );
      // GitLab passes over a merge's own false. What the merge request says here has the project's
      // rule in it, and the target branch's.
      yield* heldTo(
        "merge request",
        squash !== false || squash_on_merge === false,
        "squashes_otherwise"
      );
      // It passes over true where the project never squashes, or a rule of the target branch forbids
      // it. The second its API does not tell, so the line says it may be so.
      if (squash === true && squash_on_merge !== true) {
        yield* squashesAs(
          squash,
          yield* get(account, projectAt(project), Project)
        );
      }
      const answered = yield* write(
        account,
        "PUT",
        below(mrAt(project, iid), "/merge"),
        Merging,
        {
          ...fields,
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
      };
    })
);

export const approveMrLive = implement(approveMr, ({ revoke, sha, ...mr }) =>
  Effect.gen(function* approve() {
    yield* requirePersonApproval(approveMr);
    const { account, iid, project } = mr;
    yield* note({ iid, project, revoke, seen: sha });
    yield* isMr(mr);
    const send = (verb: "approve" | "unapprove") =>
      service.send({
        account,
        body: revoke === true ? undefined : given({ sha }),
        method: "POST",
        ...below(mrAt(project, iid), "/{verb}", { verb }),
      });
    if (revoke === true) {
      yield* send("unapprove");
      return { approved: false };
    }
    const approving = send("approve").pipe(
      sayingWhy(mr, { sha, verb: "approve" })
    );
    if (sha !== undefined) {
      // GitLab approves only while this is the head.
      yield* approving;
      return { approved: true, sha };
    }
    const { met } = yield* versionDuring(mr, approving);
    return met === undefined
      ? { approved: true }
      : { approved: true, sha: met.sha };
  })
);

export const commentMrLive = implement(
  commentMr,
  ({ body, line, old_line, old_path, path, sha, version, ...mr }) =>
    Effect.gen(function* comment() {
      yield* requirePersonApproval(commentMr);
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
        const isAdded = old_line === undefined;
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
      // A comment on a line names the versions of the diff it was written against.
      const position =
        path === undefined || pinned === undefined
          ? undefined
          : {
              ...pinned.refs,
              ...given({ new_line: line, old_line }),
              new_path: path,
              old_path: old_path ?? path,
              position_type: "text",
            };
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
    })
);

export const replyMrLive = implement(
  replyMr,
  ({ body, resolve, title_now, ...thread }) =>
    Effect.gen(function* reply() {
      yield* requirePersonApproval(replyMr);
      const { account, discussion_id, iid, project } = thread;
      yield* note({ discussion_id, iid, project, resolve });
      yield* isMr({ account, iid, project, title_now });
      yield* isThread(thread);
      const at = below(mrAt(project, iid), "/discussions/{discussion_id}", {
        discussion_id,
      });
      if (body !== undefined) {
        yield* service.send({
          account,
          body: { body },
          method: "POST",
          ...below(at, "/notes"),
        });
      }
      return resolve === undefined
        ? yield* get(account, at, Discussion)
        : yield* write(account, "PUT", at, Discussion, { resolved: resolve });
    })
);
