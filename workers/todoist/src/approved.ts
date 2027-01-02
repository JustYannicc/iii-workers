// What every change others may see goes through once the person approved it: that the id still
// names what they read, and the words they read. An id says nothing to a person, so each such
// call carries the name, and nothing is changed when Todoist calls it otherwise.
import { SignInRequired } from "connect/service";
import { Effect, Schema } from "effect";

import { NotWhatWasApproved } from "./fields.ts";
import { isPersonal, refuse } from "./places.ts";
import { todoist } from "./service.ts";
import { page, Section, TaskAnswer } from "./shapes.ts";

const Named = Schema.Struct({ id: Schema.String, name: Schema.String });

/** A project, and what Todoist says of where it is. */
const Placed = Schema.Struct({
  ...Named.fields,
  inbox_project: Schema.optionalKey(Schema.Boolean),
  parent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  workspace_id: Schema.optionalKey(Schema.Unknown),
});

/** Which of an account's things a call names, and the name the person read. */
interface Approved {
  readonly account?: string | undefined;
  readonly id: string;
  readonly name: string;
}

type What = NotWhatWasApproved["what"];

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (
  what: What,
  id: string,
  holds: boolean,
  reason: NotWhatWasApproved["reason"] = "reads_otherwise"
) =>
  holds
    ? Effect.void
    : Effect.fail(new NotWhatWasApproved({ id, reason, what }));

/** Fails unless the project is seen by those the person read about. */
export const isSeenBy = (
  {
    access,
    id,
  }: {
    readonly access?: { readonly visibility: string } | null;
    readonly id: string;
  },
  visibility_now: string
) =>
  heldTo(
    "project",
    id,
    (access?.visibility ?? "unknown") === visibility_now,
    "seen_by_others"
  );

/**
 * Fails before asking Todoist when the account's sign-in lacks a right that connect asks for
 * beside those every account has (more_scopes): only signing in again gives it.
 */
export const requireScope = Effect.fnUntraced(function* requireScope(
  named: string | undefined,
  scope: "project:delete"
) {
  const { account, scopes, sign_in_url } = yield* todoist.find(named);
  if (!scopes.includes(scope)) {
    return yield* new SignInRequired({
      account,
      reason: `the sign-in did not grant ${scope}, which this needs; signing in again asks for it.`,
      service: todoist.id,
      sign_in_url,
    });
  }
});

export const sectionAt = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { section: id },
      path: "/api/v1/sections/{section}",
    })
    .pipe(todoist.as(Section));

/** The project the person read about, or nothing is changed. */
export const isProject = Effect.fnUntraced(function* isProject({
  account,
  id,
  name,
}: Approved) {
  const found = yield* todoist
    .send({
      account,
      method: "GET",
      params: { project: id },
      path: "/api/v1/projects/{project}",
    })
    .pipe(todoist.as(Placed));
  yield* heldTo("project", id, found.name === name);
  return found;
});

/** The section the person read about, or nothing is changed. */
export const isSection = Effect.fnUntraced(function* isSection({
  account,
  id,
  name,
}: Approved) {
  const found = yield* sectionAt(account, id);
  yield* heldTo("section", id, found.name === name);
  return found;
});

export const isLabel = ({ account, id, name }: Approved) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { label: id },
      path: "/api/v1/labels/{label}",
    })
    .pipe(
      todoist.as(Named),
      Effect.flatMap((found) => heldTo("label", id, found.name === name))
    );

/** Most a page of a list holds at Todoist. */
export const PAGE = 200;

/** One page of a list. */
interface Listed<T> {
  readonly next_cursor: string | null;
  readonly results: readonly T[];
}

/** Everything a list holds, page after page. */
export const all = Effect.fnUntraced(function* all<T, E, R>(
  read: (cursor: string | undefined) => Effect.Effect<Listed<T>, E, R>
) {
  const found: T[] = [];
  let cursor: string | undefined;
  do {
    const { next_cursor, results }: Listed<T> = yield* read(cursor);
    found.push(...results);
    cursor = next_cursor ?? undefined;
  } while (cursor !== undefined);
  return found;
});

/**
 * A workspace's project, which has none below it and is below none: Todoist's parent_id is "always
 * null for workspace projects", and may be left out there.
 * https://developer.todoist.com/openapi.json, WorkspaceProjectOrderKeyView
 */
const isWorkspaces = ({ workspace_id }: typeof Placed.Type) =>
  (workspace_id ?? null) !== null;

/** What is below a project cannot be told: guessing could take along what the person never read. */
const unclear = refuse(
  409,
  "Todoist did not list the project, or did not say of every project which one it is below, so what goes along is unclear and nothing was changed: read todoist::projects::list, and todoist::projects::list-archived for one that is archived already"
);

/** Nobody can say what archiving would do to the projects below: whose they are is not known. */
const whoseUnsaid = refuse(
  409,
  "Todoist does not say whose the project is, and others are below it, so nothing was changed: archive those below it first, each with todoist::projects::archive, and then this one"
);

/** The account's projects: those in use, or the archived ones. */
const projectsAt = (
  account: string | undefined,
  path: "/api/v1/projects" | "/api/v1/projects/archived"
) =>
  all((cursor) =>
    todoist
      .send({ account, method: "GET", path, query: { cursor, limit: PAGE } })
      .pipe(todoist.as(page(Placed)))
  );

/** The open tasks of a project. */
export const openIn = (account: string | undefined, project_id: string) =>
  all((cursor) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/tasks",
        query: { cursor, limit: PAGE, project_id },
      })
      .pipe(todoist.as(page(TaskAnswer)))
  );

/** Everything below `id`, however deep. */
export const below = <
  T extends { readonly id: string; readonly parent_id?: string | null },
>(
  id: string,
  things: readonly T[]
): readonly T[] =>
  things
    .filter(({ parent_id }) => parent_id === id)
    .flatMap((child) => [child, ...below(child.id, things)]);

/** Every project below one, among those listed; fails when the list does not tell. */
const belowIn = (id: string, projects: readonly (typeof Placed.Type)[]) =>
  projects.some((project) => project.id === id) &&
  projects.every(
    (project) => project.parent_id !== undefined || isWorkspaces(project)
  )
    ? Effect.succeed(below(id, projects))
    : Effect.fail(unclear);

/**
 * Fails when others are below a project that is not known to be the person's own. A workspace's has
 * none, so none is looked for.
 */
export const standsAlone = Effect.fnUntraced(function* standsAlone(
  account: string | undefined,
  project: typeof Placed.Type,
  listed?: readonly (typeof Placed.Type)[]
) {
  if (isWorkspaces(project)) {
    return;
  }
  const projects = listed ?? (yield* projectsAt(account, "/api/v1/projects"));
  if ((yield* belowIn(project.id, projects)).length > 0) {
    return yield* whoseUnsaid;
  }
});

/**
 * Why archiving a project that is in use asks first: it goes away for others, or would not come back
 * as it was. Nothing when neither holds.
 */
export const lostInArchive = Effect.fnUntraced(function* lostInArchive(
  account: string | undefined,
  id: string
) {
  const projects = yield* projectsAt(account, "/api/v1/projects");
  const project = projects.find((one) => one.id === id);
  if (project !== undefined && !isPersonal(project)) {
    yield* standsAlone(account, project, projects);
    return "others_lose_it";
  }
  const under = yield* belowIn(id, projects);
  if (under.length > 0) {
    return "projects_below";
  }
  return (project?.parent_id ?? null) === null ? undefined : "below_another";
});

const sorted = (names: readonly string[]) => JSON.stringify(names.toSorted());

/**
 * Archiving or deleting a project takes every project below it along: the call names them all, or
 * nothing is changed. A deletion takes archived ones too.
 */
export const hasSubProjects = Effect.fnUntraced(
  function* hasSubProjects(approved: {
    readonly account?: string | undefined;
    readonly archivedToo: boolean;
    readonly names: readonly string[];
    readonly project: typeof Placed.Type;
  }) {
    const { account, archivedToo, names, project } = approved;
    const projects = isWorkspaces(project)
      ? [project]
      : [
          ...(yield* projectsAt(account, "/api/v1/projects")),
          ...(archivedToo
            ? yield* projectsAt(account, "/api/v1/projects/archived")
            : []),
        ];
    const found = yield* belowIn(project.id, projects);
    yield* heldTo(
      "project",
      project.id,
      sorted(found.map(({ name }) => name)) === sorted(names),
      "sub_projects_differ"
    );
  }
);

/** What a field was, when the call changes it. */
export const was = <F extends object, T>(changes: F, field: keyof F, now: T) =>
  changes[field] === undefined ? undefined : now;

/**
 * The words a change replaces, as they are just before it, so that whoever asked can put them back;
 * nothing when it replaces none. Todoist's null for no notes is the empty text a change takes.
 */
export const wordsBefore = <K extends string, E, R>(
  changes: { readonly [Key in K]?: string | undefined },
  keys: readonly K[],
  read: Effect.Effect<{ readonly [Key in K]?: string | null | undefined }, E, R>
): Effect.Effect<{ before?: Record<string, string> }, E, R> => {
  const replaced = keys.filter((key) => changes[key] !== undefined);
  return replaced.length === 0
    ? Effect.succeed({})
    : read.pipe(
        Effect.map((now) => ({
          before: Object.fromEntries(
            replaced.map((key) => [key, now[key] ?? ""])
          ),
        }))
      );
};
