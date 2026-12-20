// Project stock responses at the call boundary. In particular, never copy a
// session, approval, question, observer or pull request into the answer.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Id, Millis } from "./contracts.ts";

const Cursor = Schema.optionalKey(Schema.NonEmptyString);
const Page = { limit: Schema.Int, cursor: Cursor };

export const sessions = defineFunction({
  id: "session::list",
  readOnly: true,
  description: "Sessions ordered by latest update.",
  input: Schema.Struct({ ...Page, order: Schema.Literal("updated_desc") }),
  output: Schema.Struct({
    sessions: Schema.Array(
      Schema.Struct({
        session_id: Id,
        updated_at: Millis,
        status: Schema.Literals(["idle", "working", "done", "error"]),
        status_reason: Schema.optionalKey(Schema.String),
      })
    ),
    next_cursor: Cursor,
  }),
});

export const pending = defineFunction({
  id: "approval::list-pending",
  readOnly: true,
  description: "Outstanding approvals, oldest first.",
  input: Schema.Struct(Page),
  output: Schema.Struct({
    pending: Schema.Array(
      Schema.Struct({
        session_id: Id,
        turn_id: Id,
        function_call_id: Id,
        pending_at: Millis,
      })
    ),
    next_cursor: Cursor,
  }),
});

export const questions = defineFunction({
  id: "harness::ask::list",
  readOnly: true,
  description: "Open questions in session and question order.",
  input: Schema.Struct({ ...Page, state: Schema.Literal("open") }),
  output: Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({
        session_id: Id,
        turn_id: Id,
        question_id: Id,
        asked_at: Millis,
        state: Schema.Literal("open"),
      })
    ),
    cursor: Cursor,
  }),
});

export const observers = defineFunction({
  id: "harness::observers::list",
  readOnly: true,
  description: "The current observers owned by a session.",
  input: Schema.Struct({ session_id: Id }),
  output: Schema.Struct({
    observers: Schema.Array(
      Schema.Struct({
        observer_id: Id,
        created_at: Millis,
        once: Schema.Boolean,
        fires: Schema.Int,
        function_id: Schema.optionalKey(Schema.String),
        target: Schema.optionalKey(Schema.String),
        expires_at: Schema.optionalKey(Millis),
        args: Schema.optionalKey(Schema.Unknown),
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
    value: Schema.Array(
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
