// What the worker offers: ids, typed input and output, typed failures. A worker that calls them
// imports this file (`import { start } from "t3-code/contracts"`).
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { NoModelChosen, NoSuchProject, TooManyThreads } from "./failures.ts";
import { awayReason, T3Away, T3Refused, T3Unanswered } from "./t3/failures.ts";

export {
  agentModels,
  answerCard,
  cancelTurn,
  chatDeleted,
  turnEnded,
  describeAgent,
  steerTurn,
  takeTurn,
} from "./chat/contracts.ts";
export {
  NoModelChosen,
  NoSuchProject,
  NotFromHarness,
  TooManyThreads,
} from "./failures.ts";
export { T3Away, T3Refused, T3Unanswered } from "./t3/failures.ts";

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
  approvalDescribe: describeId({ id: "t3-code::threads::start" }),
  description:
    "Starts a thread in T3 Code: a coding agent works on the message in the project's folder, or in a worktree of its own. Answers as soon as T3 Code has taken it, not when the agent is done.",
  error: Schema.Union([
    T3Away,
    T3Refused,
    T3Unanswered,
    NoSuchProject,
    NoModelChosen,
    TooManyThreads,
    CallFailed,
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

/** What a person reads when an agent's call of `threads::start` waits for their yes. */
export const describeStart = describeContract(start);

export const chatOrigin = defineFunction({
  description:
    "Whether T3 Code has written in this chat or in one it came out of, so that what it asks for counts as asked for from there. For whoever decides about a held call; a failure has to be read as yes.",
  error: CallFailed,
  id: "t3-code::chats::origin",
  input: Schema.Struct({ session_id: Schema.NonEmptyString }),
  output: Schema.Struct({
    because: Schema.optionalKey(
      Schema.Literals([
        "written",
        "copy",
        "came_from_one",
        "not_known",
      ]).annotate({
        description:
          "Only with from_t3. written: T3 Code has written in this chat. copy: it shows a thread of T3 Code's. came_from_one: it came out of such a chat, as a sub-agent's does. not_known: where it came from cannot be told, which counts as yes.",
      })
    ),
    from_t3: Schema.Boolean,
  }),
  readOnly: true,
});
