// The published Drive tools return whole lists of permissions, versions and posts. A page token
// belongs to one ordering of one list, so a change between calls cannot silently skip a row.
import { createHash } from "node:crypto";

import { UnexpectedAnswer } from "connect/service";
import { byRoute, defineTools, onItsWay } from "connect/tools";
import { Effect } from "effect";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";

import { refuse } from "./drive.ts";
import { service, TOOL_MARKS } from "./service.ts";

export const driveTools = defineTools(service.service, TOOL_MARKS);

export const unreadable = (reason: string) =>
  new UnexpectedAnswer({ reason, service: "Google Drive" });

export const onDrive =
  <A, E, R>(account: string | undefined, tools: () => Effect.Effect<A, E, R>) =>
  <B, F, S>(api: Effect.Effect<B, F, S>) =>
    byRoute({ api: () => api, tools }).pipe(onItsWay(service, account));

const sizes = { permissions: 100, revisions: 200, comments: 20, replies: 20 };
const PAGE = /^drive-(?<offset>[1-9]\d{0,14})-(?<stamp>[a-f0-9]{64})$/u;

export const pageOf = <A extends { readonly id: string | null }, E, R>(
  input: {
    readonly account?: string;
    readonly file_id: string;
    readonly comment_id?: string;
    readonly limit?: number;
    readonly page_token?: string;
  },
  list: keyof typeof sizes,
  all: Effect.Effect<readonly A[], E, R>
) =>
  Effect.gen(function* page() {
    const token = input.page_token;
    const parts = token === undefined ? undefined : PAGE.exec(token)?.groups;
    if (token !== undefined && parts === undefined) {
      return yield* refuse(
        400,
        "use the page token from this list on Google's tools"
      );
    }
    const rows = yield* all;
    const start = Number(parts?.offset ?? 0);
    const size = input.limit ?? sizes[list];
    const stamp = createHash("sha256")
      .update(
        JSON.stringify([
          list,
          input.account,
          input.file_id,
          ...(input.comment_id === undefined ? [] : [input.comment_id]),
          rows.map((row) => row.id ?? row),
        ])
      )
      .digest("hex");
    if (
      parts !== undefined &&
      (parts.stamp !== stamp || start >= rows.length)
    ) {
      return yield* refuse(
        400,
        "the list changed or the page token is for another list, so read it from the start"
      );
    }
    // Count the envelope and reserve room for the cursor before admitting a row.
    let used = bytesOf(
      JSON.stringify({
        [list]: [],
        next_page_token: `drive-${rows.length}-${stamp}`,
      })
    );
    let end = start;
    for (const row of rows.slice(start, start + size)) {
      used += bytesOf(JSON.stringify(row)) + 1;
      if (used >= MOST_BYTES) {
        break;
      }
      end += 1;
    }
    if (end === start && rows.length > start) {
      return yield* refuse(
        400,
        "one item is too large for a page, so open the file in Google Drive"
      );
    }
    return {
      next_page_token: end < rows.length ? `drive-${end}-${stamp}` : null,
      rows: rows.slice(start, end),
    };
  });

export const oneOf = <A extends { readonly id: string | null }>(
  rows: readonly A[],
  id: string
) => {
  const matches = rows.filter((row) => row.id === id);
  const [found] = matches;
  if (found === undefined && rows.some((row) => row.id === null)) {
    return Effect.fail(
      unreadable("Google omitted an id needed to find this item")
    );
  }
  if (found === undefined) {
    return Effect.fail(refuse(404, "Google's tool did not list that item"));
  }
  return matches.length === 1
    ? Effect.succeed(found)
    : Effect.fail(unreadable("more than one item has the requested id"));
};
