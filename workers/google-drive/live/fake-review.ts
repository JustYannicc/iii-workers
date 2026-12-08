// The Drive fake's review: approvals, comments, replies and versions.
import { Predicate } from "effect";
import type { Answer } from "signalbox-connect/testing";

import { bodyOf, error, notFound, NOW, ok, userOf } from "./fake-kit.ts";
import type { Request, Route } from "./fake-kit.ts";
import {
  at,
  fresh,
  ID,
  listOf,
  one,
  patch,
  remove,
  stateOf,
} from "./fake-store.ts";
import type { Account, Row } from "./fake-store.ts";

const revisionsOf = (state: Account, fileId: string) => {
  const rows = listOf(state.revisions, fileId);
  if (rows.length === 0) {
    rows.push(
      {
        id: "r1",
        keepForever: false,
        kind: "drive#revision",
        mimeType: "text/plain",
        modifiedTime: "2026-12-01T08:00:00.000Z",
        size: "20",
      },
      {
        id: "r2",
        keepForever: false,
        kind: "drive#revision",
        mimeType: "text/plain",
        modifiedTime: "2026-12-06T07:30:00.000Z",
        size: "27",
      }
    );
  }
  return rows;
};

const approvalAnswer =
  (status: string, response: string) =>
  (request: Request, [fileId, id]: readonly string[]) => {
    const rows = listOf(stateOf(request.account).approvals, fileId ?? "");
    const found = rows.find((row) => row.approvalId === id);
    if (found === undefined) {
      return notFound("Approval");
    }
    Object.assign(found, { modifyTime: NOW, status });
    if (Array.isArray(found.reviewerResponses) && response !== "") {
      for (const each of found.reviewerResponses) {
        Object.assign(each, { response });
      }
    }
    return ok(found);
  };

export const APPROVALS_AND_COMMENTS: readonly Route[] = [
  // approvals
  {
    answer: (r, [f]) =>
      ok({
        items: listOf(stateOf(r.account).approvals, f ?? ""),
        kind: "drive#approvalList",
      }),
    method: "GET",
    pattern: at(`files/${ID}/approvals`),
  },
  {
    answer: (r, [f, id]) => {
      const found = listOf(stateOf(r.account).approvals, f ?? "").find(
        (row) => row.approvalId === id
      );
      return found === undefined ? notFound("Approval") : ok(found);
    },
    method: "GET",
    pattern: at(`files/${ID}/approvals/${ID}`),
  },
  {
    answer: (r, [f]) => {
      const state = stateOf(r.account);
      const given = bodyOf(r);
      const reviewers = Array.isArray(given.reviewerEmails)
        ? given.reviewerEmails
        : [];
      const id = fresh(state, "ap");
      const row: Row = {
        approvalId: id,
        createTime: NOW,
        id,
        initiator: userOf(r.account),
        kind: "drive#approval",
        modifyTime: NOW,
        reviewerResponses: reviewers.map((email: unknown) => ({
          kind: "drive#reviewerResponse",
          response: "NO_RESPONSE",
          reviewer: {
            emailAddress: String(email),
            kind: "drive#user",
            me: false,
          },
        })),
        status: "IN_PROGRESS",
        targetFileId: f,
      };
      listOf(state.approvals, f ?? "").push(row);
      return ok(row);
    },
    method: "POST",
    pattern: at(`files/${ID}/approvals:start`),
  },
  {
    answer: approvalAnswer("APPROVED", "APPROVED"),
    method: "POST",
    pattern: at(`files/${ID}/approvals/${ID}:approve`),
  },
  {
    answer: approvalAnswer("DECLINED", "DECLINED"),
    method: "POST",
    pattern: at(`files/${ID}/approvals/${ID}:decline`),
  },
  {
    answer: approvalAnswer("CANCELLED", ""),
    method: "POST",
    pattern: at(`files/${ID}/approvals/${ID}:cancel`),
  },
  {
    answer: approvalAnswer("IN_PROGRESS", ""),
    method: "POST",
    pattern: at(`files/${ID}/approvals/${ID}:comment`),
  },
  {
    answer: approvalAnswer("IN_PROGRESS", ""),
    method: "POST",
    pattern: at(`files/${ID}/approvals/${ID}:reassign`),
  },
  // comments and replies
  {
    answer: (r, [f]) =>
      ok({
        comments: listOf(stateOf(r.account).comments, f ?? ""),
        kind: "drive#commentList",
      }),
    method: "GET",
    pattern: at(`files/${ID}/comments`),
  },
  {
    answer: (r, [f, id]) =>
      one(listOf(stateOf(r.account).comments, f ?? ""), id, "Comment"),
    method: "GET",
    pattern: at(`files/${ID}/comments/${ID}`),
  },
  {
    answer: (r, [f]) => {
      const state = stateOf(r.account);
      const row: Row = {
        ...bodyOf(r),
        author: userOf(r.account),
        createdTime: NOW,
        id: fresh(state, "c"),
        kind: "drive#comment",
        modifiedTime: NOW,
        replies: [],
        resolved: false,
      };
      listOf(state.comments, f ?? "").push(row);
      return ok(row);
    },
    method: "POST",
    pattern: at(`files/${ID}/comments`),
  },
  {
    answer: (r, [f, id]) =>
      patch(
        listOf(stateOf(r.account).comments, f ?? ""),
        id,
        "Comment",
        bodyOf(r)
      ),
    method: "PATCH",
    pattern: at(`files/${ID}/comments/${ID}`),
  },
  {
    answer: (r, [f, id]) =>
      remove(listOf(stateOf(r.account).comments, f ?? ""), id, "Comment"),
    method: "DELETE",
    pattern: at(`files/${ID}/comments/${ID}`),
  },
];

const isRow = (value: unknown): value is Row =>
  Predicate.hasProperty(value, "id") && typeof value.id === "string";
const isRows = (value: unknown): value is Row[] =>
  Array.isArray(value) && value.every((each: unknown) => isRow(each));

// Replies live on their comment.
const repliesOf = (
  request: Request,
  fileId: string | undefined,
  commentId: string | undefined
): Row[] | undefined => {
  const found = listOf(stateOf(request.account).comments, fileId ?? "").find(
    (row) => row.id === commentId
  );
  if (found === undefined) {
    return undefined;
  }
  const replies: Row[] = isRows(found.replies) ? found.replies : [];
  found.replies = replies;
  return replies;
};

const withReplies =
  (
    answer: (rows: Row[], request: Request, parts: readonly string[]) => Answer
  ) =>
  (request: Request, parts: readonly string[]) => {
    const rows = repliesOf(request, parts[0], parts[1]);
    return rows === undefined
      ? notFound("Comment")
      : answer(rows, request, parts);
  };

export const REPLIES_AND_VERSIONS: readonly Route[] = [
  {
    answer: withReplies((rows) =>
      ok({ kind: "drive#replyList", replies: rows })
    ),
    method: "GET",
    pattern: at(`files/${ID}/comments/${ID}/replies`),
  },
  {
    answer: withReplies((rows, _r, parts) => one(rows, parts[2], "Reply")),
    method: "GET",
    pattern: at(`files/${ID}/comments/${ID}/replies/${ID}`),
  },
  {
    answer: withReplies((rows, r, [f, c]) => {
      const given = bodyOf(r);
      const row: Row = {
        ...given,
        author: userOf(r.account),
        createdTime: NOW,
        id: `${c}-r${rows.length + 1}`,
        kind: "drive#reply",
        modifiedTime: NOW,
      };
      rows.push(row);
      if (given.action !== undefined) {
        const comment = listOf(stateOf(r.account).comments, f ?? "").find(
          (each) => each.id === c
        );
        Object.assign(comment ?? {}, { resolved: given.action === "resolve" });
      }
      return ok(row);
    }),
    method: "POST",
    pattern: at(`files/${ID}/comments/${ID}/replies`),
  },
  {
    answer: withReplies((rows, r, parts) =>
      patch(rows, parts[2], "Reply", bodyOf(r))
    ),
    method: "PATCH",
    pattern: at(`files/${ID}/comments/${ID}/replies/${ID}`),
  },
  {
    answer: withReplies((rows, _r, parts) => remove(rows, parts[2], "Reply")),
    method: "DELETE",
    pattern: at(`files/${ID}/comments/${ID}/replies/${ID}`),
  },
  // revisions
  {
    answer: (r, [f]) =>
      ok({
        kind: "drive#revisionList",
        revisions: revisionsOf(stateOf(r.account), f ?? ""),
      }),
    method: "GET",
    pattern: at(`files/${ID}/revisions`),
  },
  {
    answer: (r, [f, id]) =>
      one(revisionsOf(stateOf(r.account), f ?? ""), id, "Revision"),
    method: "GET",
    pattern: at(`files/${ID}/revisions/${ID}`),
  },
  {
    answer: (r, [f, id]) =>
      patch(
        revisionsOf(stateOf(r.account), f ?? ""),
        id,
        "Revision",
        bodyOf(r)
      ),
    method: "PATCH",
    pattern: at(`files/${ID}/revisions/${ID}`),
  },
  {
    answer: (r, [f, id]) => {
      const rows = revisionsOf(stateOf(r.account), f ?? "");
      return rows.length === 1
        ? error(
            403,
            "The last revision cannot be deleted.",
            "cannotDeleteOnlyRevision"
          )
        : remove(rows, id, "Revision");
    },
    method: "DELETE",
    pattern: at(`files/${ID}/revisions/${ID}`),
  },
];
