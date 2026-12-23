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
  wordsBefore,
} from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  archiveProject,
  archiveWholeProject,
  Collaborator,
  createProject,
  deleteProject,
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
import { isPersonal, placeAt } from "./places.ts";
import { projectAt } from "./projects.ts";
import { todoist } from "./service.ts";
import { fitted, listed, quoted } from "./words.ts";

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
      const before = yield* wordsBefore(
        fields,
        ["name", "description"],
        projectAt(account, id)
      );
      const changed = yield* todoist
        .send({
          account,
          body: given(fields),
          method: "POST",
          params: { project: id },
          path: "/api/v1/projects/{project}",
        })
        .pipe(todoist.as(Project));
      return { ...changed, ...before };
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

export const archiveProjectLive = implement(archiveProject, ({ account, id }) =>
  Effect.gen(function* archiving() {
    const reason = yield* lostInArchive(account, id);
    if (reason !== undefined) {
      return yield* new AsksFirst({
        function_id: archiveWholeProject.id,
        id,
        reason,
      });
    }
    return yield* sendArchive(account, id);
  })
);

export const archiveWholeProjectLive = implement(
  archiveWholeProject,
  ({ account, id, name_now, sub_projects }) =>
    Effect.gen(function* archiving() {
      yield* requirePersonApproval(archiveWholeProject);
      const project = yield* isProject({ account, id, name: name_now });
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

// "For personal projects, this will make the project visible again for the initiating user. For
// workspace projects, … for all applicable workspace users": https://developer.todoist.com/openapi.json
export const unarchiveProjectLive = implement(
  unarchiveProject,
  ({ account, id }) =>
    Effect.gen(function* unarchiving() {
      if (!isPersonal(yield* placeAt(account, id))) {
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
  ({ account, id, name_now, visibility_now }) =>
    Effect.gen(function* unarchiving() {
      yield* requirePersonApproval(unarchiveSharedProject);
      const { access, name } = yield* placeAt(account, id);
      yield* heldTo("project", id, name === name_now);
      yield* heldTo(
        "project",
        id,
        (access?.visibility ?? "unknown") === visibility_now,
        "seen_by_others"
      );
      return yield* sendUnarchive(account, id);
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
        `Archive the Todoist project ${quoted(name_now, most)}, a workspace's for everyone in it. ${under(sub_projects, most)}. What comes back comes back alone, below no other`,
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
  archiveWholeProjectLive,
  unarchiveProjectLive,
  unarchiveSharedProjectLive,
  deleteProjectLive,
  listArchivedProjectsLive,
  listCollaboratorsLive,
  describeArchiveWholeProjectLive,
  describeUnarchiveSharedProjectLive,
  describeDeleteProjectLive,
] as const;
