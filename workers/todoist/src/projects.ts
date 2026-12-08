import { Effect } from "effect";
import { implement } from "iii-effect";
import { given } from "signalbox-connect/service";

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

export const getProjectLive = implement(getProject, ({ account, id }) =>
  todoist
    .send({
      account,
      method: "GET",
      path: `/api/v1/projects/${encodeURIComponent(id)}`,
    })
    .pipe(todoist.as(Project))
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

export const createCommentLive = implement(
  createComment,
  ({ account, ...fields }) =>
    todoist
      .send({
        account,
        body: given(fields),
        method: "POST",
        path: "/api/v1/comments",
      })
      .pipe(todoist.as(Comment))
);
