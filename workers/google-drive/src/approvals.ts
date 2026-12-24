import { given } from "connect/service";
// Approvals on a file. Reviewers' addresses go to Google and back to the caller, never onto the
// wide event.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow } from "./as-read.ts";
import {
  approveApproval,
  cancelApproval,
  commentApproval,
  declineApproval,
  getApproval,
  listApprovals,
  reassignApproval,
  startApproval,
} from "./contracts.ts";
import { ask, at, below, note, person, User } from "./drive.ts";
import type { At } from "./drive.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/approvals#Approval
// Approvals answer only the fields asked for:
// https://developers.google.com/workspace/drive/api/guides/fields-parameter
const FIELDS =
  "approvalId,targetFileId,createTime,modifyTime,completeTime,dueTime,status,initiator,reviewerResponses,approvedRevisionId";
const Time = Schema.optionalKey(Schema.String);
const GoogleApproval = Schema.Struct({
  approvalId: Schema.String,
  approvedRevisionId: Schema.optionalKey(Schema.String),
  completeTime: Time,
  createTime: Time,
  dueTime: Time,
  initiator: Schema.optionalKey(User),
  modifyTime: Time,
  reviewerResponses: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        response: Schema.optionalKey(Schema.String),
        reviewer: Schema.optionalKey(User),
      })
    )
  ),
  status: Schema.optionalKey(Schema.String),
  targetFileId: Schema.optionalKey(Schema.String),
});

const approval = (fileId: string) => (found: typeof GoogleApproval.Type) => ({
  approved_revision_id: found.approvedRevisionId ?? null,
  completed_at: found.completeTime ?? null,
  created_at: found.createTime ?? null,
  due_at: found.dueTime ?? null,
  file_id: found.targetFileId ?? fileId,
  id: found.approvalId,
  initiator: found.initiator === undefined ? null : person(found.initiator),
  modified_at: found.modifyTime ?? null,
  reviewers: (found.reviewerResponses ?? []).map((each) => ({
    response: each.response ?? "NO_RESPONSE",
    reviewer: person(each.reviewer ?? {}),
  })),
  status: found.status ?? "STATUS_UNSPECIFIED",
});

const noted = (fileId: string, found: typeof GoogleApproval.Type) =>
  note({
    approval: {
      file_id: fileId,
      id: found.approvalId,
      reviewers: found.reviewerResponses?.length ?? 0,
      status: found.status ?? null,
    },
  });

const one = (
  input: { readonly account?: string; readonly file_id: string },
  request: {
    method: "GET" | "POST";
    path: string;
    params?: At["params"];
    body?: unknown;
  }
) =>
  ask(GoogleApproval, {
    account: input.account,
    ...request,
    query: { fields: FIELDS },
  }).pipe(
    Effect.tap((found) => noted(input.file_id, found)),
    Effect.map(approval(input.file_id))
  );

const on = (input: { readonly file_id: string; readonly id: string }) =>
  at("files/{file_id}/approvals/{id}", {
    file_id: input.file_id,
    id: input.id,
  });

// https://developers.google.com/workspace/drive/api/reference/rest/v3/approvals/list
export const listApprovalsLive = implement(listApprovals, (input) =>
  ask(
    Schema.Struct({
      items: Schema.optionalKey(Schema.Array(GoogleApproval)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    {
      account: input.account,
      method: "GET",
      ...at("files/{file_id}/approvals", { file_id: input.file_id }),
      query: {
        fields: `nextPageToken,items(${FIELDS})`,
        pageSize: input.limit,
        pageToken: input.page_token,
      },
    }
  ).pipe(
    Effect.tap((page) =>
      note({
        approvals: { count: page.items?.length ?? 0, file_id: input.file_id },
      })
    ),
    Effect.map((page) => ({
      approvals: (page.items ?? []).map(approval(input.file_id)),
      next_page_token: page.nextPageToken ?? null,
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/approvals/get
export const getApprovalLive = implement(getApproval, (input) =>
  one(input, { method: "GET", ...on(input) })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/approvals/start
export const startApprovalLive = implement(startApproval, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(startApproval);
    yield* theFileNow(input);
    return yield* one(input, {
      body: given({
        dueTime: input.due_at,
        fileContentChangeBehavior:
          input.on_change === undefined
            ? undefined
            : { keep: "NO_APPROVAL_ACTION", reset: "RESET_APPROVAL" }[
                input.on_change
              ],
        lockFile: input.lock_file,
        message: input.message,
        reviewerEmails: input.reviewers,
      }),
      method: "POST",
      ...below(
        at("files/{file_id}/approvals", { file_id: input.file_id }),
        ":start"
      ),
    });
  })
);

/** The approval a call names, once it is on that file and was asked for by whom the person read. */
const theApprovalNow = Effect.fnUntraced(function* theApprovalNow(input: {
  readonly account?: string;
  readonly file_id: string;
  readonly file_name: string;
  readonly id: string;
  readonly mime_type: string;
  readonly started_by: string | null;
}) {
  yield* theFileNow(input);
  const { initiator } = yield* one(input, { method: "GET", ...on(input) });
  yield* heldTo(
    "who asked for the approval",
    (initiator?.email ?? initiator?.name ?? null) === input.started_by
  );
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/approvals/approve (and
// decline, cancel, comment: the same request with another verb)
const answered = (
  verb: "approve" | "decline" | "cancel" | "comment",
  input: {
    readonly account?: string;
    readonly file_id: string;
    readonly id: string;
    readonly message?: string;
  }
) =>
  one(input, {
    body: given({ message: input.message }),
    method: "POST",
    ...below(on(input), ":{verb}", { verb }),
  });

export const approveApprovalLive = implement(approveApproval, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(approveApproval);
    yield* theApprovalNow(input);
    return yield* answered("approve", input);
  })
);
export const declineApprovalLive = implement(declineApproval, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(declineApproval);
    yield* theApprovalNow(input);
    return yield* answered("decline", input);
  })
);
export const cancelApprovalLive = implement(cancelApproval, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(cancelApproval);
    yield* theApprovalNow(input);
    return yield* answered("cancel", input);
  })
);
export const commentApprovalLive = implement(commentApproval, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(commentApproval);
    yield* theApprovalNow(input);
    return yield* answered("comment", input);
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/approvals/reassign
export const reassignApprovalLive = implement(reassignApproval, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(reassignApproval);
    yield* theApprovalNow(input);
    return yield* one(input, {
      body: given({
        addReviewers: input.add?.map((email) => ({
          addedReviewerEmail: email,
        })),
        message: input.message,
        replaceReviewers: input.replace?.map((each) => ({
          addedReviewerEmail: each.to,
          removedReviewerEmail: each.from,
        })),
      }),
      method: "POST",
      ...below(on(input), ":reassign"),
    });
  })
);
