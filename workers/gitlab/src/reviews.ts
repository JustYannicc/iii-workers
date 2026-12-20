import { given, UnexpectedAnswer } from "connect/service";
// Reviewing a merge request: its threads, approving, commenting (on a line of the diff, which
// first reads the commits GitLab pins the comment to), and answering or resolving a thread.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  approveMr,
  commentMr,
  Discussion,
  listMrDiscussions,
  replyMr,
} from "./contracts.ts";
import { below, get, getPage, mrAt, pageOf, write } from "./requests.ts";
import { note, service } from "./service.ts";

export const listMrDiscussionsLive = implement(
  listMrDiscussions,
  ({ account, iid, project, ...paging }) =>
    Effect.gen(function* discussions() {
      yield* note({ iid, project });
      const page = yield* pageOf(paging);
      const found = yield* getPage(
        account,
        below(mrAt(project, iid), "/discussions"),
        Discussion,
        page
      );
      return { discussions: found.items, next_page: found.next_page };
    })
);

export const approveMrLive = implement(
  approveMr,
  ({ account, iid, project, revoke, sha }) =>
    note({ iid, project, revoke }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: revoke === true ? undefined : { sha },
          method: "POST",
          ...below(mrAt(project, iid), "/{verb}", {
            verb: revoke === true ? "unapprove" : "approve",
          }),
        })
      ),
      Effect.as({ approved: revoke !== true })
    )
);

const DiffRefs = Schema.Struct({
  diff_refs: Schema.Struct({
    base_sha: Schema.String,
    head_sha: Schema.String,
    start_sha: Schema.String,
  }),
});

export const commentMrLive = implement(
  commentMr,
  ({ account, body, iid, line, old_line, old_path, path, project }) =>
    Effect.gen(function* comment() {
      yield* note({ iid, on_line: path !== undefined, project });
      const at = mrAt(project, iid);
      // A comment on a line names the versions of the diff it was written against.
      const position =
        path === undefined
          ? undefined
          : given({
              ...(yield* get(account, at, DiffRefs)).diff_refs,
              new_line: line,
              new_path: path,
              old_line,
              old_path: old_path ?? path,
              position_type: "text",
            });
      const discussion = yield* write(
        account,
        "POST",
        below(at, "/discussions"),
        Discussion,
        {
          body,
          position,
        }
      );
      const [first] = discussion.notes;
      if (first === undefined) {
        return yield* new UnexpectedAnswer({
          reason: "the new thread held no comment",
          service: "GitLab",
        });
      }
      return { discussion_id: discussion.id, note: first };
    })
);

export const replyMrLive = implement(
  replyMr,
  ({ account, body, discussion_id, iid, project, resolve }) =>
    Effect.gen(function* reply() {
      yield* note({ discussion_id, iid, project, resolve });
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
