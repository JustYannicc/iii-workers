// Whose project a change lands in. What is done in a shared project is seen by everyone in it, so
// the functions that need no approval look here first and refuse one.
import { Id, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { todoist } from "./service.ts";
import { Section, Task } from "./shapes.ts";

/** The parts of a project that say who sees it. */
const Place = Schema.Struct({
  access: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ visibility: Schema.String }))
  ),
  id: Id,
  inbox_project: Schema.optionalKey(Schema.Boolean),
  is_shared: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  workspace_id: Schema.optionalKey(Schema.Unknown),
});

type Account = string | undefined;

export const taskAt = (account: Account, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { task: id },
      path: "/api/v1/tasks/{task}",
    })
    .pipe(todoist.as(Task));

const placeAt = (account: Account, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { id },
      path: "/api/v1/projects/{id}",
    })
    .pipe(todoist.as(Place));

const sectionAt = (account: Account, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { id },
      path: "/api/v1/sections/{id}",
    })
    .pipe(todoist.as(Section));

/** The Inbox's project, where Todoist puts a task that names no place. */
export const inboxOf = (account: Account) =>
  todoist.send({ account, method: "GET", path: "/api/v1/user" }).pipe(
    todoist.as(Schema.Struct({ inbox_project_id: Id })),
    Effect.map(({ inbox_project_id }) => inbox_project_id)
  );

const refuse = (status: number, reason: string) =>
  new ServiceRefused({ reason, service: "Todoist", status });

/** Where a change is asked to land; every one given counts, since Todoist does not say which wins. */
export interface Where {
  readonly project_id?: string | undefined;
  readonly section_id?: string | undefined;
  /** A task: the one changed or commented on, or the parent of a new one. */
  readonly task_id?: string | undefined;
}

/** The projects those places are in, each once. */
const projectsOf = (account: Account, where: Where) =>
  Effect.gen(function* inProjects() {
    const found = new Set<string>();
    if (where.project_id !== undefined) {
      found.add(where.project_id);
    }
    if (where.section_id !== undefined) {
      found.add((yield* sectionAt(account, where.section_id)).project_id);
    }
    if (where.task_id !== undefined) {
      found.add((yield* taskAt(account, where.task_id)).project_id);
    }
    return [...found];
  });

/**
 * Only the person sees it: a personal project (only those say whether they are the Inbox), not
 * shared, and with access restricted to its people. Anything Todoist leaves out counts as shared.
 * Its `public_key` says nothing here: Todoist gives one for restricted projects too.
 * https://developer.todoist.com/api/v1/#tag/Projects
 */
const onlyMine = (place: typeof Place.Type) =>
  place.is_shared === false &&
  place.access?.visibility === "restricted" &&
  place.inbox_project !== undefined &&
  (place.workspace_id ?? null) === null;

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

/** Fails unless all of those places are in one project, with the name the person approved. */
export const inProject = (account: Account, where: Where, name: string) =>
  Effect.gen(function* sameProject() {
    const [id, ...others] = yield* projectsOf(account, where);
    if (
      id === undefined ||
      others.length > 0 ||
      (yield* placeAt(account, id)).name !== name
    ) {
      return yield* another;
    }
  });

/** Fails unless the task has the title, and its project the name, that the person approved. */
export const sameTask = (
  account: Account,
  id: string,
  approved: { readonly project_name: string; readonly title: string }
) =>
  Effect.gen(function* sameTitle() {
    const { content, project_id } = yield* taskAt(account, id);
    if (content !== approved.title) {
      return yield* another;
    }
    yield* inProject(account, { project_id }, approved.project_name);
  });
