// Project stock responses at the call boundary: of a chat its title and agent, of what waits its kind,
// and never a message, a question, a call's arguments or a pull request's text.
import { Schema, SchemaGetter } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Id, Millis } from "./contracts.ts";

const Cursor = Schema.optionalKey(Schema.NonEmptyString);

const SessionRow = Schema.Struct({
  session_id: Id,
  title: Schema.String,
  updated_at: Millis,
  // Text, so a status iii adds shows as an unknown outcome and never fails the whole page.
  status: Schema.String,
  status_reason: Schema.optionalKey(Schema.String),
  harness: Schema.optionalKey(Schema.String),
  // Any JSON: an app writes it, and one that wrote something else must not cost the page.
  metadata: Schema.optionalKey(Schema.Json),
});
export type Session = typeof SessionRow.Type;

export const sessions = defineFunction({
  id: "session::list",
  readOnly: true,
  description: "Main chats ordered by latest update.",
  input: Schema.Struct({
    limit: Schema.Int,
    cursor: Cursor,
    kinds: Schema.Array(Schema.Literals(["user", "automation"])),
    order: Schema.Literal("updated_desc"),
    roots: Schema.Literal(true),
    side_chats: Schema.Literal(false),
  }),
  output: Schema.Struct({
    sessions: Schema.Array(SessionRow),
    next_cursor: Cursor,
  }),
});

// Neither stock function accepts a row limit. Slice before decoding the
// individual rows so an oversized response cannot force more projections.
const rowLimit = 100;
const bounded = <S extends Schema.Constraint>(row: S) =>
  Schema.Unknown.pipe(
    Schema.decodeTo(
      Schema.Struct({ rows: Schema.Unknown, limited: Schema.Boolean }),
      {
        decode: SchemaGetter.transform((value) => ({
          rows: Array.isArray(value) ? value.slice(0, rowLimit) : value,
          limited: Array.isArray(value) && value.length > rowLimit,
        })),
        encode: SchemaGetter.transform(({ rows }) => rows),
      }
    ),
    Schema.decodeTo(
      Schema.Struct({ rows: Schema.Array(row), limited: Schema.Boolean })
    )
  );

export const needsYou = defineFunction({
  id: "harness::needs-you::list",
  readOnly: true,
  description: "Everything that waits on the person, oldest first.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    items: bounded(
      Schema.Struct({
        id: Schema.String,
        // Text, for the same reason as a chat's status.
        kind: Schema.String,
        root_session_id: Id,
        since_ms: Millis,
        harness: Schema.String,
        title: Schema.optionalKey(Schema.String),
      })
    ),
  }),
});

const Pull = {
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  author: Schema.Struct({ login: Id }),
  state: Schema.Literals(["OPEN", "MERGED", "CLOSED"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
};

export const pulls = defineFunction({
  id: "github::pr::list",
  readOnly: true,
  description: "Pull requests in a repository by author and search query.",
  input: Schema.Struct({
    repo: Schema.String,
    author: Id,
    state: Schema.Literal("all"),
    search: Schema.String,
    limit: Schema.Int,
  }),
  output: Schema.Struct({ value: Schema.Array(Schema.Struct(Pull)) }),
});

const OnePull = Schema.Struct({ repo: Schema.String, number: Schema.Int });

export const view = defineFunction({
  id: "github::pr::view",
  readOnly: true,
  description: "Merge time of a pull request.",
  input: OnePull,
  output: Schema.Struct({
    value: Schema.Struct({ ...Pull, mergedAt: Schema.String }),
  }),
});

export const checks = defineFunction({
  id: "github::pr::checks",
  readOnly: true,
  description: "Check outcomes on a pull request.",
  input: OnePull,
  output: Schema.Struct({
    value: bounded(
      Schema.Struct({
        bucket: Schema.Literals([
          "pass",
          "fail",
          "pending",
          "skipping",
          "cancel",
        ]),
        startedAt: Schema.NullOr(Schema.String),
        completedAt: Schema.NullOr(Schema.String),
      })
    ),
  }),
});
