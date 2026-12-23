/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What the worker offers: ids, typed input and output, typed failures. A worker that calls them
// imports this file (`import { start } from "t3-code/contracts"`).
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { awayReason, T3Away, T3Refused, T3Unanswered } from "./t3/failures.ts";

export { T3Away, T3Refused, T3Unanswered } from "./t3/failures.ts";

/** No project of T3's has this id, name or folder, or two have this name. */
export class NoSuchProject extends Schema.TaggedError<NoSuchProject>()(
  "NoSuchProject",
  { found: Schema.Int, project: Schema.String }
) {
  override get message() {
    return this.found === 0
      ? `T3 Code has no project ${JSON.stringify(this.project)}`
      : `T3 Code has ${this.found} projects named ${JSON.stringify(this.project)}: give the id`;
  }
}

/** Neither the call, the project nor the settings name an agent and a model. */
export class NoModelChosen extends Schema.TaggedError<NoModelChosen>()(
  "NoModelChosen",
  { project: Schema.String }
) {
  override get message() {
    return `No agent and model are chosen for ${this.project}: give both, or set the defaults in t3-code's settings`;
  }
}

export const status = defineFunction({
  description:
    "Whether T3 Code is connected, since when, and if not, why; with the number of its projects and threads.",
  id: "t3-code::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    connected: Schema.Boolean,
    projects: Schema.Int,
    reason: Schema.optionalKey(
      awayReason.annotate({
        description:
          "off: the machine names no T3 Code. no_token: the token's secret cannot be read. bad_token: what the secret holds is no token. refused: T3 Code does not take the token. unreachable: it does not answer. failing: it answers with an error of its own.",
      })
    ),
    since: Schema.String,
    threads: Schema.Int,
  }),
  readOnly: true,
});

export const projects = defineFunction({
  description: "T3 Code's projects: id, name, folder and default agent.",
  error: T3Away,
  id: "t3-code::projects::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    projects: Schema.Array(
      Schema.Struct({
        folder: Schema.String,
        model: Schema.optionalKey(Schema.String),
        name: Schema.String,
        project_id: Schema.String,
        provider: Schema.optionalKey(Schema.String),
      })
    ),
  }),
  readOnly: true,
});

export const threads = defineFunction({
  description:
    "T3 Code's threads that are not archived, the last changed first: title, project, status and whether one waits for an answer.",
  error: Schema.Union([T3Away, NoSuchProject]),
  id: "t3-code::threads::list",
  input: Schema.Struct({
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })).annotate(
        { description: "How many at most; 50 when left out" }
      )
    ),
    project: Schema.optionalKey(
      Schema.String.annotate({
        description: "Only this project's: its id, name or folder",
      })
    ),
  }),
  output: Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        project_id: Schema.String,
        status: Schema.String.annotate({
          description:
            "T3 Code's own word: idle, queued, preparing, starting, running, waiting, completed, interrupted, failed, cancelled or rolled_back",
        }),
        thread_id: Schema.String,
        title: Schema.String,
        updated_at: Schema.String,
        waits_for_answer: Schema.Boolean,
      })
    ),
    total: Schema.Int,
  }),
  readOnly: true,
});

export const start = defineFunction({
  description:
    "Starts a thread in T3 Code: a coding agent works on the message in the project's folder, or in a worktree of its own. Answers as soon as T3 Code has taken it, not when the agent is done.",
  error: Schema.Union([
    T3Away,
    T3Refused,
    T3Unanswered,
    NoSuchProject,
    NoModelChosen,
  ]),
  id: "t3-code::threads::start",
  input: Schema.Struct({
    message: Schema.NonEmptyString.annotate({
      description: "What the agent is asked to do",
    }),
    model: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The agent's model, as T3 Code names it; given together with provider",
      })
    ),
    project: Schema.NonEmptyString.annotate({
      description: "The project's id, name or folder",
    }),
    provider: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The agent, by the id of its entry in T3 Code, such as codex or claudeAgent",
      })
    ),
    request_id: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Your own id for this request: with the same project and message again, it answers the thread it started and starts nothing",
      })
    ),
    title: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description: "The thread's title; T3 Code writes one when left out",
      })
    ),
    worktree: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The branch to start a new worktree from; left out, the agent works in the project's folder",
      })
    ),
  }),
  // The agent works in the person's own projects. The models it uses are theirs already, so
  // nothing is bought and nobody else is told.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    already_started: Schema.Boolean.annotate({
      description: "This very request had started the thread before",
    }),
    thread_id: Schema.String,
  }),
});
