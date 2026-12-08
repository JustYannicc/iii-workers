// The Drive fake beyond files: sharing, access requests, approvals, comments, versions, labels,
// shared drives and the account. In memory, per account, in Drive's documented shapes.
import { Predicate } from "effect";
import type { Answer } from "signalbox-connect/testing";

import {
  bodyOf,
  error,
  notFound,
  NOW,
  ok,
  routed,
  userOf,
} from "./fake-kit.ts";
import type { Request, Route } from "./fake-kit.ts";

type Row = Record<string, unknown> & { id: string };

interface Account {
  readonly permissions: Map<string, Row[]>;
  readonly comments: Map<string, Row[]>;
  readonly approvals: Map<string, Row[]>;
  readonly revisions: Map<string, Row[]>;
  readonly drives: Row[];
  next: number;
}

const accounts = new Map<string, Account>();
const stateOf = (name: string): Account => {
  const found = accounts.get(name);
  if (found !== undefined) {
    return found;
  }
  const made: Account = {
    approvals: new Map(),
    comments: new Map(),
    drives: [
      {
        createdTime: "2026-01-02T03:04:05.000Z",
        hidden: false,
        id: `0A${name}TeamDrive`,
        kind: "drive#drive",
        name: "Team",
      },
    ],
    next: 1,
    permissions: new Map(),
    revisions: new Map(),
  };
  accounts.set(name, made);
  return made;
};

const listOf = (map: Map<string, Row[]>, key: string): Row[] => {
  const found = map.get(key);
  if (found !== undefined) {
    return found;
  }
  const made: Row[] = [];
  map.set(key, made);
  return made;
};

const fresh = (state: Account, prefix: string) => {
  state.next += 1;
  return `${prefix}${state.next}`;
};

const ID = "([A-Za-z0-9_-]+)";
const at = (rest: string) => new RegExp(`^/drive/v3/${rest}$`, "u");

const one = (rows: readonly Row[], id: string | undefined, what: string) => {
  const found = rows.find((row) => row.id === id);
  return found === undefined ? notFound(what) : ok(found);
};

const patch = (
  rows: Row[],
  id: string | undefined,
  what: string,
  changes: Record<string, unknown>
) => {
  const found = rows.find((row) => row.id === id);
  if (found === undefined) {
    return notFound(what);
  }
  Object.assign(found, changes, { modifiedTime: NOW });
  return ok(found);
};

const remove = (rows: Row[], id: string | undefined, what: string): Answer => {
  const index = rows.findIndex((row) => row.id === id);
  if (index === -1) {
    return notFound(what);
  }
  rows.splice(index, 1);
  return { body: null, status: 204 };
};

/** Seed a file's versions, so a proof can list, keep and delete one. */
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

const ROUTES: readonly Route[] = [
  // permissions
  {
    answer: (r, [f]) =>
      ok({
        kind: "drive#permissionList",
        permissions: listOf(stateOf(r.account).permissions, f ?? ""),
      }),
    method: "GET",
    pattern: at(`files/${ID}/permissions`),
  },
  {
    answer: (r, [f, id]) =>
      one(listOf(stateOf(r.account).permissions, f ?? ""), id, "Permission"),
    method: "GET",
    pattern: at(`files/${ID}/permissions/${ID}`),
  },
  {
    answer: (r, [f]) => {
      const state = stateOf(r.account);
      const row: Row = {
        ...bodyOf(r),
        displayName: "Someone",
        id: fresh(state, "perm"),
        kind: "drive#permission",
      };
      listOf(state.permissions, f ?? "").push(row);
      return ok(row);
    },
    method: "POST",
    pattern: at(`files/${ID}/permissions`),
  },
  {
    answer: (r, [f, id]) =>
      patch(
        listOf(stateOf(r.account).permissions, f ?? ""),
        id,
        "Permission",
        bodyOf(r)
      ),
    method: "PATCH",
    pattern: at(`files/${ID}/permissions/${ID}`),
  },
  {
    answer: (r, [f, id]) =>
      remove(listOf(stateOf(r.account).permissions, f ?? ""), id, "Permission"),
    method: "DELETE",
    pattern: at(`files/${ID}/permissions/${ID}`),
  },
  // access proposals: one waits on every file
  {
    answer: (_r, [f]) =>
      ok({
        accessProposals: [
          {
            createTime: NOW,
            fileId: f,
            proposalId: "prop1",
            recipientEmailAddress: "grace@example.com",
            requestMessage: "May I see this?",
            requesterEmailAddress: "grace@example.com",
            rolesAndViews: [{ role: "reader" }],
          },
        ],
      }),
    method: "GET",
    pattern: at(`files/${ID}/accessproposals`),
  },
  {
    answer: (_r, [f, id]) =>
      id === "prop1"
        ? ok({
            createTime: NOW,
            fileId: f,
            proposalId: id,
            requesterEmailAddress: "grace@example.com",
            rolesAndViews: [{ role: "reader" }],
          })
        : notFound("Access proposal"),
    method: "GET",
    pattern: at(`files/${ID}/accessproposals/${ID}`),
  },
  {
    answer: (r) =>
      bodyOf(r).action === "ACCEPT" && !Array.isArray(bodyOf(r).role)
        ? error(400, "A role is required to accept.", "badRequest")
        : ok({}),
    method: "POST",
    pattern: at(`files/${ID}/accessproposals/${ID}:resolve`),
  },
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

const MORE: readonly Route[] = [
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
  // labels: one label on every file, which modify replaces
  {
    answer: () =>
      ok({
        kind: "drive#labelList",
        labels: [
          {
            fields: {
              status: { id: "status", text: ["draft"], valueType: "text" },
            },
            id: "label1",
            kind: "drive#label",
            revisionId: "1",
          },
        ],
      }),
    method: "GET",
    pattern: at(`files/${ID}/listLabels`),
  },
  {
    answer: () =>
      ok({
        kind: "drive#modifyLabelsResponse",
        modifiedLabels: [
          {
            fields: {
              status: { id: "status", text: ["final"], valueType: "text" },
            },
            id: "label1",
            kind: "drive#label",
            revisionId: "2",
          },
        ],
      }),
    method: "POST",
    pattern: at(`files/${ID}/modifyLabels`),
  },
  // shared drives
  {
    answer: (r) =>
      ok({ drives: stateOf(r.account).drives, kind: "drive#driveList" }),
    method: "GET",
    pattern: at("drives"),
  },
  {
    answer: (r, [id]) => one(stateOf(r.account).drives, id, "Shared drive"),
    method: "GET",
    pattern: at(`drives/${ID}`),
  },
  {
    answer: (r) => {
      const state = stateOf(r.account);
      const requestId = r.query?.requestId ?? "";
      if (state.drives.some((row) => row.requestId === requestId)) {
        return error(
          409,
          "A shared drive with this request id exists.",
          "duplicate"
        );
      }
      const row: Row = {
        ...bodyOf(r),
        createdTime: NOW,
        hidden: false,
        id: fresh(state, "0Adrive"),
        kind: "drive#drive",
        requestId,
      };
      state.drives.push(row);
      return ok(row);
    },
    method: "POST",
    pattern: at("drives"),
  },
  {
    answer: (r, [id]) =>
      patch(stateOf(r.account).drives, id, "Shared drive", bodyOf(r)),
    method: "PATCH",
    pattern: at(`drives/${ID}`),
  },
  {
    answer: (r, [id]) =>
      patch(stateOf(r.account).drives, id, "Shared drive", { hidden: true }),
    method: "POST",
    pattern: at(`drives/${ID}/hide`),
  },
  {
    answer: (r, [id]) =>
      patch(stateOf(r.account).drives, id, "Shared drive", { hidden: false }),
    method: "POST",
    pattern: at(`drives/${ID}/unhide`),
  },
  {
    answer: (r, [id]) => remove(stateOf(r.account).drives, id, "Shared drive"),
    method: "DELETE",
    pattern: at(`drives/${ID}`),
  },
  // the account
  {
    answer: (r) =>
      ok({
        canCreateDrives: true,
        kind: "drive#about",
        maxUploadSize: "5242880000000",
        storageQuota: {
          limit: "16106127360",
          usage: "524288",
          usageInDrive: "262144",
          usageInDriveTrash: "0",
        },
        user: userOf(r.account),
      }),
    method: "GET",
    pattern: at("about"),
  },
  {
    answer: () =>
      ok({
        defaultAppIds: ["app1"],
        items: [
          {
            authorized: true,
            id: "app1",
            installed: true,
            kind: "drive#app",
            name: "Diagrams",
            objectType: "diagram",
            primaryMimeTypes: ["application/vnd.jgraph.mxfile"],
            supportsCreate: true,
          },
        ],
        kind: "drive#appList",
      }),
    method: "GET",
    pattern: at("apps"),
  },
  {
    answer: (_r, [id]) =>
      id === "app1"
        ? ok({ authorized: true, id, installed: true, name: "Diagrams" })
        : notFound("App"),
    method: "GET",
    pattern: at(`apps/${ID}`),
  },
  {
    answer: () => ok({ kind: "drive#startPageToken", startPageToken: "100" }),
    method: "GET",
    pattern: at("changes/startPageToken"),
  },
  {
    answer: (r) =>
      ok({
        changes:
          r.query?.pageToken === "100"
            ? [
                {
                  changeType: "file",
                  fileId: "1PersonalNotesText000000",
                  kind: "drive#change",
                  removed: true,
                  time: NOW,
                },
              ]
            : [],
        kind: "drive#changeList",
        newStartPageToken: "101",
      }),
    method: "GET",
    pattern: at("changes"),
  },
  {
    answer: (_r, [name]) => ok({ done: true, name }),
    method: "GET",
    pattern: at(`operations/${ID}`),
  },
];

/** The fake's answer for anything but files themselves; undefined for a route it does not know. */
export const others = (request: Request): Answer | undefined =>
  routed(ROUTES, request) ?? routed(MORE, request);
