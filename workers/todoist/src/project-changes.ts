// Projects made, changed, put away and deleted, the archived ones and who shares one. What asks
// waits for the person's approval, then checks the project is the one they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  hasSubProjects,
  heldTo,
  isProject,
  lostInArchive,
  requireScope,
  standsAlone,
  was,
} from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  archiveProject,
  archiveSharedProject,
  archiveWholeProject,
  Collaborator,
  createProject,
  deleteProject,
  describeArchiveSharedProject,
  describeArchiveWholeProject,
  describeDeleteProject,
  describeUnarchiveSharedProject,
  listArchivedProjects,
  listCollaborators,
  page,
  Project,
  unarchiveProject,
  unarchiveSharedProject,
  updateProject,
} from "./contracts.ts";
import { isPersonal, placeAt, refuse } from "./places.ts";
import { projectAt } from "./projects.ts";
import { todoist } from "./service.ts";
import { fitted, listed, quoted, whole } from "./words.ts";

export const createProjectLive = implement(
  createProject,
  ({ account, ...fields }) =>
    Effect.gen(function* creating() {
      const log = yield* EvlogLogger;
      const made = yield* todoist
        .send({
          account,
          body: given(fields),
          method: "POST",
          path: "/api/v1/projects",
        })
        .pipe(todoist.as(Project));
      log.set({ todoist: { project: made.id } });
      return made;
    })
);

export const updateProjectLive = implement(
  updateProject,
  ({ account, id, ...fields }) =>
    Effect.gen(function* updating() {
      const now = yield* projectAt(account, id);
      const changed = yield* todoist
        .send({
          account,
          body: given(fields),
          method: "POST",
          params: { project: id },
          path: "/api/v1/projects/{project}",
        })
        .pipe(todoist.as(Project));
      return {
        ...changed,
        before: given({
          color: was(fields, "color", now.color),
          description: was(fields, "description", now.description),
          is_favorite: was(fields, "is_favorite", now.is_favorite),
          name: was(fields, "name", now.name),
          view_style: was(fields, "view_style", now.view_style),
        }),
      };
    })
);

const sendArchive = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "POST",
      params: { project: id },
      path: "/api/v1/projects/{project}/archive",
    })
    .pipe(todoist.as(Project));

// "For personal projects, this will archive it just for the initiating user (leaving it visible to
// any other collaborators). For workspace projects, this will archive it for all workspace users":
// https://developer.todoist.com/openapi.json
export const archiveProjectLive = implement(archiveProject, ({ account, id }) =>
  Effect.gen(function* archiving() {
    const reason = yield* lostInArchive(account, id);
    if (reason !== undefined) {
      return yield* new AsksFirst({
        function_id:
          reason === "others_lose_it"
            ? archiveSharedProject.id
            : archiveWholeProject.id,
        id,
        reason,
      });
    }
    return yield* sendArchive(account, id);
  })
);

/** The project has the name, and is seen by those, that the person read about. */
const isSeenAs = Effect.fnUntraced(function* isSeenAs({
  account,
  id,
  name_now,
  visibility_now,
}: typeof unarchiveSharedProject.input.Type) {
  const project = yield* placeAt(account, id);
  yield* heldTo("project", id, project.name === name_now);
  yield* heldTo(
    "project",
    id,
    (project.access?.visibility ?? "unknown") === visibility_now,
    "seen_by_others"
  );
  return project;
});

export const archiveSharedProjectLive = implement(
  archiveSharedProject,
  (input) =>
    Effect.gen(function* archiving() {
      yield* requirePersonApproval(archiveSharedProject);
      const { account, id } = input;
      const project = yield* isSeenAs(input);
      // A personal one would stay with the others in it, which is not what the person read.
      yield* heldTo("project", id, !isPersonal(project), "seen_by_others");
      yield* standsAlone(account, project);
      return yield* sendArchive(account, id);
    })
);

export const archiveWholeProjectLive = implement(
  archiveWholeProject,
  ({ account, id, name_now, sub_projects }) =>
    Effect.gen(function* archiving() {
      yield* requirePersonApproval(archiveWholeProject);
      const project = yield* isProject({ account, id, name: name_now });
      if (!isPersonal(project)) {
        yield* standsAlone(account, project);
        return yield* new AsksFirst({
          function_id: archiveSharedProject.id,
          id,
          reason: "others_lose_it",
        });
      }
      yield* hasSubProjects({
        account,
        archivedToo: false,
        names: sub_projects,
        project,
      });
      return yield* sendArchive(account, id);
    })
);

const sendUnarchive = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "POST",
      params: { project: id },
      path: "/api/v1/projects/{project}/unarchive",
    })
    .pipe(todoist.as(Project));

/** Bringing back one that is in use would only take a sub-project out of its place. */
const isArchived = ({ is_archived }: { readonly is_archived?: boolean }) =>
  is_archived === true
    ? Effect.void
    : Effect.fail(
        refuse(
          409,
          "Todoist does not have the project among the archived ones, so nothing was changed: todoist::projects::list-archived lists them"
        )
      );

// "For personal projects, this will make the project visible again for the initiating user. For
// workspace projects, … for all applicable workspace users": https://developer.todoist.com/openapi.json
export const unarchiveProjectLive = implement(
  unarchiveProject,
  ({ account, id }) =>
    Effect.gen(function* unarchiving() {
      const project = yield* placeAt(account, id);
      yield* isArchived(project);
      if (!isPersonal(project)) {
        return yield* new AsksFirst({
          function_id: unarchiveSharedProject.id,
          id,
          reason: "others_see_it",
        });
      }
      return yield* sendUnarchive(account, id);
    })
);

export const unarchiveSharedProjectLive = implement(
  unarchiveSharedProject,
  (input) =>
    Effect.gen(function* unarchiving() {
      yield* requirePersonApproval(unarchiveSharedProject);
      yield* isArchived(yield* isSeenAs(input));
      return yield* sendUnarchive(input.account, input.id);
    })
);

export const deleteProjectLive = implement(
  deleteProject,
  ({ account, id, name_now, sub_projects }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteProject);
      yield* requireScope(account, "project:delete");
      const project = yield* isProject({ account, id, name: name_now });
      yield* hasSubProjects({
        account,
        archivedToo: true,
        names: sub_projects,
        project,
      });
      yield* todoist.send({
        account,
        method: "DELETE",
        params: { project: id },
        path: "/api/v1/projects/{project}",
      });
      return { id };
    })
);

export const listArchivedProjectsLive = implement(
  listArchivedProjects,
  ({ account, cursor, limit }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/projects/archived",
        query: { cursor, limit },
      })
      .pipe(
        todoist.as(page(Project)),
        Effect.map(({ next_cursor, results }) => ({
          next_cursor,
          projects: results,
        }))
      )
);

export const listCollaboratorsLive = implement(
  listCollaborators,
  ({ account, cursor, limit, project_id }) =>
    todoist
      .send({
        account,
        method: "GET",
        params: { project: project_id },
        path: "/api/v1/projects/{project}/collaborators",
        query: { cursor, limit },
      })
      .pipe(
        todoist.as(page(Collaborator)),
        Effect.map(({ next_cursor, results }) => ({
          collaborators: results,
          next_cursor,
        }))
      )
);

/** The projects below one, as the person reads them: how many, and each by name. */
const under = (names: readonly string[], most: number) => {
  if (names.length === 0) {
    return "No project is below it";
  }
  const go =
    names.length === 1
      ? "The project below it goes too"
      : `The ${names.length} projects below it go too`;
  return `${go}: ${listed(names, most)}`;
};

/**
 * For whom a workspace's project goes away, all who see it, and that Todoist tells its people
 * ("Archive Project" and "Live notifications", https://developer.todoist.com/api/v1).
 */
const LOSERS = {
  public: "It goes away for ANYONE with its link, and its people are told",
  restricted: "It goes away for the people in it, and they are told",
  team: "It goes away for everyone in its workspace, and its people are told",
  unknown:
    "It goes away for all who see it, whoever they are; its people are told",
} as const;

// The name is shown whole: the contract takes none the line has no room for.
export const describeArchiveSharedProjectLive = implementDescription(
  describeArchiveSharedProject,
  ({
    account,
    id,
    name_now,
    visibility_now,
  }: typeof archiveSharedProject.input.Type) =>
    fitted(
      () =>
        `Archive the Todoist project ${whole(name_now)}. ${LOSERS[visibility_now]}`,
      account,
      id
    )
);

export const describeArchiveWholeProjectLive = implementDescription(
  describeArchiveWholeProject,
  ({
    account,
    id,
    name_now,
    sub_projects,
  }: typeof archiveWholeProject.input.Type) =>
    fitted(
      (most) =>
        `Archive the Todoist project ${quoted(name_now, most)} for you alone. ${under(sub_projects, most)}. What comes back comes back alone, below no other`,
      account,
      id
    )
);

/** Who sees a workspace's project once it is back. */
const SEERS = {
  public: "ANYONE with its link can see it again",
  restricted: "The people in it can see it again",
  team: "Everyone in its workspace can see it again",
  unknown: "Others can see it again; Todoist does not say who",
} as const;

export const describeUnarchiveSharedProjectLive = implementDescription(
  describeUnarchiveSharedProject,
  ({
    account,
    id,
    name_now,
    visibility_now,
  }: typeof unarchiveSharedProject.input.Type) =>
    fitted(
      (most) =>
        `Bring the archived Todoist project ${quoted(name_now, most)} back. ${SEERS[visibility_now]}`,
      account,
      id
    )
);

export const describeDeleteProjectLive = implementDescription(
  describeDeleteProject,
  ({ account, id, name_now, sub_projects }: typeof deleteProject.input.Type) =>
    fitted(
      (most) =>
        `Delete the Todoist project ${quoted(name_now, most)} for good, with every section and task, for everyone who shares it. ${under(sub_projects, most)}`,
      account,
      id
    )
);

export const projectChangesLive = [
  createProjectLive,
  updateProjectLive,
  archiveProjectLive,
  archiveSharedProjectLive,
  archiveWholeProjectLive,
  unarchiveProjectLive,
  unarchiveSharedProjectLive,
  deleteProjectLive,
  listArchivedProjectsLive,
  listCollaboratorsLive,
  describeArchiveSharedProjectLive,
  describeArchiveWholeProjectLive,
  describeUnarchiveSharedProjectLive,
  describeDeleteProjectLive,
] as const;
