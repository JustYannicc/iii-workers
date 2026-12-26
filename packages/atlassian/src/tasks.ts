// Writes that Atlassian only begins: it answers 303, which its document calls the success, and works on
// in a task of its own. Such a function answers that it was started, with the task where it can be told,
// and fails for a task that has failed by then. scripts/openapi.ts reads which writes those are out of
// Atlassian's documents into openapi/tasks.json.
import type { RedirectedTo } from "connect/service";
import { Effect, Option, Schema } from "effect";
import type { JsonSchema } from "effect";
import { isNumber } from "effect/Predicate";
import { EvlogLogger } from "iii-effect";

import held from "../openapi/tasks.json" with { type: "json" };
import type { Operation, OperationTable, Sender } from "./api.ts";
import { textAt, textsAt, valueAt } from "./given.ts";
import { requestOf } from "./request.ts";

const SEE_OTHER = 303;
/** How Atlassian documents a task: the one read that says how it stands. */
const TASK_PATH = "/rest/api/3/task/{taskId}";
/**
 * The bulk operations that say so here too: they answer 201 with the id of a task of another sort, which
 * has a read of its own and says of each issue what became of it.
 */
const QUEUED = new Set(["POST /rest/api/3/bulk/issues/fields"]);
const QUEUE_PATH = "/rest/api/3/bulk/queue/{taskId}";
const TASK_IN_PATH = /^\/rest\/api\/3\/task\/(?<task>[\w-]{1,64})$/u;

/** By document, then by method and path: `always`, or `sometimes` where it can also be done at once. */
const byDocument = new Map(
  Object.entries(held).map(([document, operations]) => [
    document,
    new Map<string, string>(Object.entries(operations)),
  ])
);
/**
 * Whether `operation` begins a task, by Atlassian's document, `queued` for a bulk operation; undefined for
 * one that does not.
 */
export const beginsTask = (
  { document }: Pick<OperationTable, "document">,
  { method, path }: Pick<Operation, "method" | "path">
) =>
  document === "jira" && QUEUED.has(`${method} ${path}`)
    ? "queued"
    : byDocument.get(document)?.get(`${method} ${path}`);

/** The operation of `table` that says how a task of `operation` stands. */
const taskOf = (table: OperationTable, operation: Operation) => {
  const read =
    beginsTask(table, operation) === "queued" ? QUEUE_PATH : TASK_PATH;
  const found = table.operations.find(
    ({ method, path }) => method === "GET" && path === read
  );
  if (found === undefined) {
    throw new Error(`${table.document}: nothing there reads a task`);
  }
  return found;
};

/** The function that says how a task of `operation` stands. */
const lookBy = (table: OperationTable, operation: Operation) =>
  `${table.worker}::${table.segment}::${taskOf(table, operation).name}`;

/**
 * What a write that begins a task comes to: its answer, or the id of the task; undefined where Atlassian
 * answered as it does when it begins one, and nobody can tell which.
 */
export type Begun =
  | { readonly answer: unknown }
  | { readonly task: string | undefined };

/**
 * One write that may begin a task, by the kit's `sendHeld`, with nothing followed: the redirect says
 * which task it is. `root` is the path of the site the call goes to, and only a task under it, or under
 * none, is this call's. `site` is the site's own address, where Atlassian may keep the task too: connect
 * tells no more of that than its host, so the task is not known then. Any other redirect is no word of a
 * task, and fails as it does.
 */
export const begins = <
  E extends {
    readonly _tag: string;
    readonly redirected_to?: string;
    readonly status?: number;
  },
  R,
>(
  { root, site }: { readonly root: string; readonly site: string },
  sendHeld: (
    held: (to: RedirectedTo) => undefined
  ) => Effect.Effect<unknown, E, R>
): Effect.Effect<Begun, E, R> =>
  Effect.suspend(() => {
    let task: string | undefined;
    return sendHeld(({ path }) => {
      const under = path.startsWith(`${root}/`)
        ? path.slice(root.length)
        : path;
      task = TASK_IN_PATH.exec(under)?.groups?.task;
    }).pipe(
      Effect.map((answer): Begun => ({ answer })),
      Effect.catchIf(
        ({ _tag, redirected_to, status }) =>
          _tag === "ServiceRefused" &&
          status === SEE_OTHER &&
          (task !== undefined || redirected_to === new URL(site).hostname),
        () => Effect.succeed<Begun>({ task })
      )
    );
  });

/** Atlassian began what was asked and gave up on it. */
export class TaskFailed extends Schema.TaggedError<TaskFailed>()("TaskFailed", {
  look: Schema.String.annotate({
    description: "Where to see why, and what of it was done.",
  }),
  status: Schema.Literals(["CANCELLED", "DEAD", "FAILED"]),
  task_id: Schema.NullOr(Schema.String),
}) {
  override get message() {
    return `Atlassian began it and did not finish it: its task${this.task_id === null ? "" : ` ${this.task_id}`} is ${this.status}. Part of it may be done. ${this.look}`;
  }
}
const isFailed = Schema.is(TaskFailed.fields.status);

const COMPLETE = "COMPLETE";
/** The task's id in the answer of a bulk operation. */
const readQueued = Schema.decodeUnknownOption(
  Schema.Struct({ taskId: Schema.NonEmptyString })
);
const readJson = Schema.decodeUnknownOption(Schema.Json);
/** The names and values of an object; undefined for any other value. */
const entriesOf = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json)
);
/** Whether it is one of Atlassian's collections of errors, which has its messages in it. */
const hasMessages = Schema.is(Schema.Struct({ errorMessages: Schema.Json }));
/** Neither null nor empty: Atlassian writes no error as `[]`, `{}` or `""`. */
const isSomething = (value: Schema.Json) =>
  !["null", "[]", "{}", '""'].includes(JSON.stringify(value));

const NOT_AGAIN = "It can take minutes. Do not send it again meanwhile.";
const LOOK = `Atlassian answered as it does when it begins such work, and does not say as which task: look whether what was to change has changed. ${NOT_AGAIN}`;

/** What a write that begins a task answers, beside its own answer where it can be done at once. */
export const begunSchema = (
  table: OperationTable,
  operation: Operation,
  answer: JsonSchema.JsonSchema
): JsonSchema.JsonSchema => {
  const how = beginsTask(table, operation);
  if (how === undefined) {
    return answer;
  }
  const begun: JsonSchema.JsonSchema = {
    properties: {
      finished: {
        description:
          "Whether the task says it is complete, which it can be with errors: look says so and where they stand. False while it is not, or when that cannot be told.",
        type: "boolean",
      },
      look: {
        description: "Where to look how it ends.",
        type: "string",
      },
      started: {
        description:
          "true: Atlassian began it. likely: it answered as it does when it begins, and nobody can tell more. It works on in the background: neither says that it is done.",
        enum: [true, "likely"],
      },
      // Any JSON: the work has begun by then, and a task that reads otherwise than documented must not
      // turn that into a failure, since whoever reads one sends the call again.
      task: {
        description: `The task as it stood right after, as ${lookBy(table, operation)} answers it; null when it could not be read.`,
      },
      task_id: {
        description: "The task's id; null when Atlassian does not say it.",
        type: ["string", "null"],
      },
    },
    required: ["finished", "look", "started", "task", "task_id"],
    type: "object",
  };
  return how === "sometimes" ? { anyOf: [begun, answer] } : begun;
};

/** What a function's description says of it, after Atlassian's own words. */
export const begunSaid = (table: OperationTable, operation: Operation) => {
  const how = beginsTask(table, operation);
  if (how === undefined) {
    return "";
  }
  return ` ${how === "sometimes" ? "It may only begin" : "It only begins"} the work, and answers so (started): ${lookBy(table, operation)} says how it ends.`;
};

/**
 * Whether a task's result lists an error or something it left unchanged, however deep. As in Atlassian's
 * example `errors` holds its messages and, by field, more `errors`; both can be there and empty.
 */
const listsErrors = (value: Schema.Json): boolean => {
  if (Array.isArray(value)) {
    return value.some(listsErrors);
  }
  const all = Option.getOrElse(entriesOf(value), (): Schema.JsonObject => ({}));
  return Object.entries(all).some(([name, each]) => {
    const isListed =
      ["errorMessages", "unmodifiedIssues"].includes(name) ||
      (name === "errors" && !hasMessages(each));
    return (isListed && isSomething(each)) || listsErrors(each);
  });
};
/** How many issues a bulk operation was sent for; undefined for a task of another sort. */
const namedBy = (
  table: OperationTable,
  operation: Operation,
  body: Schema.Json
) =>
  beginsTask(table, operation) === "queued"
    ? new Set(textsAt(body, "selectedIssueIdsOrKeys")).size
    : undefined;
const countAt = (task: Schema.Json, field: string) => {
  const count = valueAt(task, field);
  return isNumber(count) ? count : 0;
};
/**
 * What a bulk operation that is complete says of the `named` issues it was sent for. Those it counts as
 * invalid or out of the person's sight it counts whether they were changed or not.
 */
const endOf = (task: Schema.Json, named: number) => {
  const all = Math.max(named, countAt(task, "totalIssueCount"));
  const done = new Set(textsAt(task, "processedAccessibleIssues")).size;
  const failed = Object.keys(
    Option.getOrElse(
      entriesOf(valueAt(task, "failedAccessibleIssues")),
      (): Schema.JsonObject => ({})
    )
  ).length;
  const untold = Math.max(
    all - done - failed,
    countAt(task, "invalidOrInaccessibleIssueCount")
  );
  return failed + untold === 0
    ? "It is complete."
    : [
        `It is complete, and says of ${done} of ${all} issues that they were changed.`,
        ...(failed === 0
          ? []
          : [
              `${failed} failed: task.failedAccessibleIssues has their ids and why.`,
            ]),
        ...(untold === 0
          ? []
          : [
              `It does not say what became of ${untold}: read the issues again.`,
            ]),
      ].join(" ");
};
/** Where to look, by the task's id and how it stands. */
const lookAt = (
  table: OperationTable,
  operation: Operation,
  id: string,
  {
    named,
    task,
  }: { readonly named: number | undefined; readonly task: Schema.Json }
) => {
  if (textAt(task, "status") !== COMPLETE) {
    return `${lookBy(table, operation)} with the taskId ${id} says how it ends. ${NOT_AGAIN}`;
  }
  if (named !== undefined) {
    return endOf(task, named);
  }
  const result = valueAt(task, "result");
  return result !== undefined && listsErrors(result)
    ? "It is complete, with errors: task.result lists them, and what was not changed."
    : "It is complete.";
};
/** The answer by how the task stands, as `begunSchema` has it; a task that failed is a failure. */
const asBegun = (
  table: OperationTable,
  operation: Operation,
  id: string | undefined,
  come: Parameters<typeof lookAt>[3]
) => {
  const { task } = come;
  const status = textAt(task, "status");
  const look = id === undefined ? LOOK : lookAt(table, operation, id, come);
  return isFailed(status)
    ? Effect.fail(new TaskFailed({ look, status, task_id: id ?? null }))
    : Effect.succeed({
        finished: status === COMPLETE,
        look,
        started: id === undefined ? "likely" : true,
        task,
        task_id: id ?? null,
      });
};

/**
 * Sends a write that begins a task and looks once how the task stands. That look changes nothing of
 * what was begun: when it fails, the answer says so by a task that is null.
 */
export const callBeginning = <F, R>(
  table: OperationTable,
  operation: Operation,
  at: Pick<Sender<F, R>, "root" | "send">,
  begin: NonNullable<Sender<F, R>["begin"]>,
  request: Parameters<typeof begin>[0]
) =>
  Effect.gen(function* begun() {
    const log = yield* EvlogLogger;
    const named = namedBy(
      table,
      operation,
      Option.getOrNull(readJson(request.body))
    );
    const answered = yield* begin(request);
    const queued =
      "answer" in answered && beginsTask(table, operation) === "queued"
        ? Option.map(readQueued(answered.answer), ({ taskId }) => taskId)
        : Option.none();
    const came: Begun = Option.match(queued, {
      onNone: () => answered,
      onSome: (task) => ({ task }),
    });
    if ("answer" in came) {
      if (beginsTask(table, operation) === "sometimes") {
        return came.answer ?? null;
      }
      // Done at once, which Atlassian does not document: a task only where it says how it stands.
      const done = Option.getOrNull(readJson(came.answer));
      const id = textAt(done, "id");
      return id !== undefined && (textAt(done, "status") ?? "") !== ""
        ? yield* asBegun(table, operation, id, { named, task: done })
        : yield* asBegun(table, operation, undefined, { named, task: null });
    }
    const { task: id } = came;
    log.set({ [table.worker]: { task: id ?? "unknown" } });
    if (id === undefined) {
      return yield* asBegun(table, operation, undefined, { named, task: null });
    }
    const task = yield* at
      .send(requestOf(table, taskOf(table, operation), { taskId: id }, at.root))
      .pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            log.set({ [table.worker]: { task_unread: true } });
          })
        ),
        Effect.option
      );
    const read = task.pipe(Option.flatMap(readJson), Option.getOrNull);
    return yield* asBegun(table, operation, id, { named, task: read });
  });
