// Projects made, changed, put away and deleted, the archived ones and who shares one. What asks
// waits for the person's approval, then checks the project is the one they read about.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAccount,
  hasSubProjects,
  isProject,
  projectsBelow,
  quoted,
  requireScope,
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
  listArchivedProjects,
  listCollaborators,
  page,
  Project,
  unarchiveProject,
  updateProject,
} from "./contracts.ts";
import { todoist } from "./service.ts";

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
    todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        params: { project: id },
        path: "/api/v1/projects/{project}",
      })
      .pipe(todoist.as(Project))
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
    const under = yield* projectsBelow(account, id);
    if (under.length > 0) {
      yield* new AsksFirst({ function_id: archiveWholeProject.id, id });
    }
    return yield* sendArchive(account, id);
  })
);

export const archiveWholeProjectLive = implement(
  archiveWholeProject,
  ({ account, id, name_now, sub_projects }) =>
    Effect.gen(function* archiving() {
      yield* requirePersonApproval(archiveWholeProject);
      yield* isProject({ account, id, name: name_now });
      yield* hasSubProjects({
        account,
        archivedToo: false,
        id,
        names: sub_projects,
      });
      return yield* sendArchive(account, id);
    })
);

export const unarchiveProjectLive = implement(
  unarchiveProject,
  ({ account, id }) =>
    todoist
      .send({
        account,
        method: "POST",
        params: { project: id },
        path: "/api/v1/projects/{project}/unarchive",
      })
      .pipe(todoist.as(Project))
);

export const deleteProjectLive = implement(
  deleteProject,
  ({ account, id, name_now, sub_projects }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteProject);
      yield* requireScope(account, "project:delete");
      yield* isProject({ account, id, name: name_now });
      yield* hasSubProjects({
        account,
        archivedToo: true,
        id,
        names: sub_projects,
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
const below = (names: readonly string[]) => {
  if (names.length === 0) {
    return "No project is below it.";
  }
  const go =
    names.length === 1
      ? "The project below it goes too"
      : `The ${names.length} projects below it go too`;
  return `${go}: ${names.map(quoted).join(", ")}.`;
};

export const describeArchiveWholeProjectLive = implementDescription(
  describeArchiveWholeProject,
  ({
    account,
    id,
    name_now,
    sub_projects,
  }: typeof archiveWholeProject.input.Type) =>
    `Archive the Todoist project ${quoted(name_now)} (${id}) of ${asAccount(account)}. ${below(sub_projects)} A workspace's project is archived for everyone in it.`
);

export const describeDeleteProjectLive = implementDescription(
  describeDeleteProject,
  ({ account, id, name_now, sub_projects }: typeof deleteProject.input.Type) =>
    `Delete the Todoist project ${quoted(name_now)} (${id}) of ${asAccount(account)} for good. ${below(sub_projects)} Every section and task goes too, for everyone who shares them.`
);

export const projectChangesLive = [
  createProjectLive,
  updateProjectLive,
  archiveProjectLive,
  archiveWholeProjectLive,
  unarchiveProjectLive,
  deleteProjectLive,
  listArchivedProjectsLive,
  listCollaboratorsLive,
  describeArchiveWholeProjectLive,
  describeDeleteProjectLive,
] as const;
