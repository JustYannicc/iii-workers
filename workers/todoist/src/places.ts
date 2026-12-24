// Who hears of a change. A comment reaches everyone in a shared project, and Todoist tells people
// that a task of theirs is done or open again, so the functions for those look here first and refuse
// what may reach somebody else.
import { Id, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { todoist } from "./service.ts";
import { Due, HeldTask, page, Task } from "./shapes.ts";

/** The parts of a project that say who sees it. */
const Place = Schema.Struct({
  access: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ visibility: Schema.String }))
  ),
  id: Id,
  inbox_project: Schema.optionalKey(Schema.Boolean),
  is_archived: Schema.optionalKey(Schema.Boolean),
  is_shared: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  workspace_id: Schema.optionalKey(Schema.Unknown),
});

type Account = string | undefined;

export const readTask = (account: Account, id: string) =>
  todoist.send({
    account,
    method: "GET",
    params: { task: id },
    path: "/api/v1/tasks/{task}",
  });

export const taskAt = (account: Account, id: string) =>
  readTask(account, id).pipe(todoist.as(Task));

/** The task with who has it. */
export const heldTaskAt = (account: Account, id: string) =>
  readTask(account, id).pipe(todoist.as(HeldTask));

const Uid = Schema.optionalKey(Schema.NullOr(Schema.String));
/** A task with the people Todoist may tell of it. */
const Peopled = Schema.Struct({
  added_by_uid: Uid,
  assigned_by_uid: Uid,
  due: Schema.NullOr(Due),
  parent_id: Schema.NullOr(Id),
  project_id: Id,
  responsible_uid: Uid,
});

const myUid = (account: Account) =>
  todoist.send({ account, method: "GET", path: "/api/v1/user" }).pipe(
    todoist.as(Schema.Struct({ id: Id })),
    Effect.map(({ id }) => id)
  );

/** Whether the task has open tasks under it, which are completed with it; a list cut short may. */
const hasOpenSubtasks = (account: Account, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      path: "/api/v1/tasks",
      query: { limit: 1, parent_id: id },
    })
    .pipe(
      todoist.as(page(Schema.Struct({ id: Id }))),
      Effect.map(
        ({ next_cursor, results }) => results.length > 0 || next_cursor !== null
      )
    );

export const placeAt = (account: Account, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { id },
      path: "/api/v1/projects/{id}",
    })
    .pipe(todoist.as(Place));

export const refuse = (status: number, reason: string) =>
  new ServiceRefused({ reason, service: "Todoist", status });

/** Where a comment is asked to go. */
export interface Where {
  readonly project_id?: string | undefined;
  readonly task_id?: string | undefined;
}

/** The projects those places are in, each once. */
const projectsOf = (account: Account, where: Where) =>
  Effect.gen(function* inProjects() {
    const found = new Set<string>();
    if (where.project_id !== undefined) {
      found.add(where.project_id);
    }
    if (where.task_id !== undefined) {
      found.add((yield* taskAt(account, where.task_id)).project_id);
    }
    return [...found];
  });

/** A personal project, shared or not: only those say whether they are the Inbox. */
export const isPersonal = ({
  inbox_project,
  workspace_id,
}: Pick<typeof Place.Type, "inbox_project" | "workspace_id">) =>
  inbox_project !== undefined && (workspace_id ?? null) === null;

/**
 * Only the person sees it: a personal project, not shared, and with access restricted to its
 * people. Anything Todoist leaves out counts as shared.
 * Its `public_key` says nothing here: Todoist gives one for restricted projects too.
 * https://developer.todoist.com/api/v1/#tag/Projects
 */
export const onlyMine = (place: typeof Place.Type) =>
  place.is_shared === false &&
  place.access?.visibility === "restricted" &&
  isPersonal(place);

/** Fails when any of those places is in a project others may see; `instead` is what asks first. */
export const notShared = (account: Account, where: Where, instead: string) =>
  Effect.gen(function* own() {
    for (const id of yield* projectsOf(account, where)) {
      if (!onlyMine(yield* placeAt(account, id))) {
        return yield* refuse(
          403,
          `the project is shared, so others would see this, and nothing was done: use ${instead}, which needs the person's approval`
        );
      }
    }
  });

const another = refuse(
  409,
  "Todoist has another title or project name there than the ones approved, and nothing was done: read them with todoist::tasks::get and todoist::projects::get"
);

/**
 * Whether only the person has to do with the task: they made it, and whoever assigned it or has it is
 * nobody else. A maker Todoist does not name, or a field it leaves out, may be somebody else.
 */
const onlyMyTask = (task: typeof Peopled.Type, me: string) =>
  task.added_by_uid === me &&
  [task.assigned_by_uid, task.responsible_uid].every(
    (uid) => uid === null || uid === me
  );

/**
 * The task, when completing or reopening it tells nobody else; `instead` is what asks first.
 * Todoist tells whoever made or assigned a task, and whoever has it, that it is done or open again.
 * Completing one completes its sub-tasks, and reopening one reopens the tasks above it: whose those
 * are is not looked up, so in a shared project they count as somebody else's.
 * https://developer.todoist.com/api/v1/#tag/Tasks
 */
export const tellsNobody = (
  account: Account,
  id: string,
  act: "close" | "reopen",
  instead: string
) =>
  Effect.gen(function* quietly() {
    const task = yield* readTask(account, id).pipe(todoist.as(Peopled));
    if (onlyMine(yield* placeAt(account, task.project_id))) {
      return task;
    }
    const others =
      !onlyMyTask(task, yield* myUid(account)) ||
      (act === "close"
        ? yield* hasOpenSubtasks(account, id)
        : task.parent_id !== null);
    if (others) {
      return yield* refuse(
        403,
        `the project is shared and Todoist may tell somebody else of this, and nothing was done: use ${instead}, which needs the person's approval`
      );
    }
    return task;
  });

/** The project all of those places are in, when it has the name the person approved. */
export const inProject = (account: Account, where: Where, name: string) =>
  Effect.gen(function* sameProject() {
    const [id, ...others] = yield* projectsOf(account, where);
    if (id === undefined || others.length > 0) {
      return yield* another;
    }
    const place = yield* placeAt(account, id);
    if (place.name !== name) {
      return yield* another;
    }
    return place;
  });

/** The task and its project, when they have the title and the name the person approved. */
export const sameTask = (
  account: Account,
  id: string,
  approved: { readonly project_name: string; readonly title: string }
) =>
  Effect.gen(function* sameTitle() {
    const task = yield* taskAt(account, id);
    if (task.content !== approved.title) {
      return yield* another;
    }
    const { project_id } = task;
    const place = yield* inProject(
      account,
      { project_id },
      approved.project_name
    );
    return { place, task };
  });
