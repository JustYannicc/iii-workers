import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  Comment,
  createComment,
  getProject,
  Label,
  listComments,
  listLabels,
  listProjects,
  listSections,
  page,
  Project,
  Section,
} from "./contracts.ts";
import { notShared } from "./places.ts";
import { todoist } from "./service.ts";

export const listProjectsLive = implement(
  listProjects,
  ({ account, cursor, limit }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/projects",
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

export const projectAt = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { id },
      path: "/api/v1/projects/{id}",
    })
    .pipe(todoist.as(Project));

export const getProjectLive = implement(getProject, ({ account, id }) =>
  projectAt(account, id)
);

export const listSectionsLive = implement(
  listSections,
  ({ account, cursor, limit, project_id }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/sections",
        query: { cursor, limit, project_id },
      })
      .pipe(
        todoist.as(page(Section)),
        Effect.map(({ next_cursor, results }) => ({
          next_cursor,
          sections: results,
        }))
      )
);

export const listLabelsLive = implement(
  listLabels,
  ({ account, cursor, limit }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/labels",
        query: { cursor, limit },
      })
      .pipe(
        todoist.as(page(Label)),
        Effect.map(({ next_cursor, results }) => ({
          labels: results,
          next_cursor,
        }))
      )
);

export const listCommentsLive = implement(
  listComments,
  ({ account, cursor, limit, project_id, task_id }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/comments",
        query: { cursor, limit, project_id, task_id },
      })
      .pipe(
        todoist.as(page(Comment)),
        Effect.map(({ next_cursor, results }) => ({
          comments: results,
          next_cursor,
        }))
      )
);

/** A comment as Todoist takes it, wherever it goes; see tasks.ts for who may call it. */
export const comment = ({
  account,
  ...fields
}: typeof createComment.input.Type) =>
  todoist
    .send({
      account,
      body: given(fields),
      method: "POST",
      path: "/api/v1/comments",
    })
    .pipe(todoist.as(Comment));

export const createCommentLive = implement(createComment, (input) =>
  notShared(
    input.account,
    { project_id: input.project_id, task_id: input.task_id },
    "todoist::comments::create-shared"
  ).pipe(Effect.andThen(comment(input)))
);
