// The Drive fake's sharing: permissions and requests for access.
import { bodyOf, error, notFound, NOW, ok } from "./fake-kit.ts";
import type { Route } from "./fake-kit.ts";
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
import type { Row } from "./fake-store.ts";

export const SHARING: readonly Route[] = [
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
            recipientEmailAddress: "grace@example.com",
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
];
