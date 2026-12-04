import { Effect } from "effect";
import { implement } from "iii-effect";

import { as, given, todoist } from "./api.ts";
import {
  Comment,
  createComment,
  getProject,
  listComments,
  listProjects,
  page,
  Project,
} from "./contracts.ts";

export const listProjectsLive = implement(
  listProjects,
  ({ account, cursor, limit }) =>
    todoist({
      account,
      method: "GET",
      path: "/api/v1/projects",
      query: { cursor, limit },
    }).pipe(
      as(page(Project)),
      Effect.map(({ next_cursor, results }) => ({
        next_cursor,
        projects: results,
      }))
    )
);

export const getProjectLive = implement(getProject, ({ account, id }) =>
  todoist({
    account,
    method: "GET",
    path: `/api/v1/projects/${encodeURIComponent(id)}`,
  }).pipe(as(Project))
);

export const listCommentsLive = implement(
  listComments,
  ({ account, cursor, limit, project_id, task_id }) =>
    todoist({
      account,
      method: "GET",
      path: "/api/v1/comments",
      query: { cursor, limit, project_id, task_id },
    }).pipe(
      as(page(Comment)),
      Effect.map(({ next_cursor, results }) => ({
        comments: results,
        next_cursor,
      }))
    )
);

export const createCommentLive = implement(
  createComment,
  ({ account, ...fields }) =>
    todoist({
      account,
      body: given(fields),
      method: "POST",
      path: "/api/v1/comments",
    }).pipe(as(Comment))
);
