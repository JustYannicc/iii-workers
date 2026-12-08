// The Drive fake's versions of a file: listed, kept, published, downloaded, deleted.
import { bodyOf, error, ok } from "./fake-kit.ts";
import type { Route } from "./fake-kit.ts";
import { at, ID, listOf, one, patch, remove, stateOf } from "./fake-store.ts";
import type { Account } from "./fake-store.ts";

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

export const VERSIONS: readonly Route[] = [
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
      r.query?.alt === "media"
        ? {
            body: Buffer.from(`version ${id} of ${f}`, "utf-8").toString(
              "base64"
            ),
            content_type: "text/plain",
            status: 200,
          }
        : one(revisionsOf(stateOf(r.account), f ?? ""), id, "Revision"),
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
