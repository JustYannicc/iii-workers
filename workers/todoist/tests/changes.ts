// Every change that asks the person first, one row each, for approved.test.ts and request-paths.test.ts.
import type { Sent } from "connect/testing";

import {
  archiveWholeProject,
  assignTask,
  deleteComment,
  deleteLabel,
  deleteProject,
  deleteSection,
  deleteTask,
  describeArchiveWholeProject,
  describeAssignTask,
  describeDeleteComment,
  describeDeleteLabel,
  describeDeleteProject,
  describeDeleteSection,
  describeDeleteTask,
  describeUpdateComment,
  updateComment,
} from "../src/contracts.ts";
import { always, change } from "./change.ts";
import type { Change } from "./change.ts";
import {
  COMMENT,
  COMMENT_KEPT,
  LABEL,
  NOTHING,
  ok,
  PROJECT,
  PROJECT_KEPT,
  SECTION,
  TASK,
  TASK_KEPT,
  THEIRS,
} from "./fixtures.ts";
import type { Json } from "./fixtures.ts";

const project = { account: "work", id: PROJECT.id, name_now: "Launch" };
const section = { account: "work", id: SECTION.id, name_now: "Groceries" };
const label = { account: "work", id: LABEL.id, name_now: "Priority" };
const comment = {
  account: "work",
  id: COMMENT.id,
  starts_with: "Looks good to me.",
};

const task = { account: "work", id: TASK.id, task_now: "Buy Milk" };

const otherProject = { ...PROJECT, name: "Holidays" };
const otherSection = { ...SECTION, name: "Holidays" };
const otherLabel = { ...LABEL, name: "Holidays" };
const otherTask = { ...THEIRS, content: "Water the plants" };
const otherComment = { ...COMMENT, content: "It looks good" };
const listed = (one: Json) => ({ next_cursor: null, results: [one] });

/** Someone the project is shared with. */
const JANE = { email: "jane@example.com", id: "7654321", name: "Jane Doe" };
/** A task below the one, and one below that. */
const BELOW = [
  { ...TASK, id: "t2", parent_id: TASK.id },
  { ...TASK, id: "t3", parent_id: "t2" },
];

/** Projects below Launch: one, one below that, and one that is archived. */
const SUB = [
  { ...PROJECT, id: "sub1", name: "Posters", parent_id: PROJECT.id },
  { ...PROJECT, id: "sub2", name: "Print shop", parent_id: "sub1" },
];
const ARCHIVED_SUB = {
  ...PROJECT,
  id: "sub3",
  is_archived: true,
  name: "Old drafts",
  parent_id: PROJECT.id,
};
/** The project, and the lists that say what is below it, beside one that is not. */
const withSubProjects =
  (one: Json) =>
  ({ path }: Sent): Json => {
    if (path === "/api/v1/projects") {
      return {
        next_cursor: null,
        results: [PROJECT, ...SUB, { ...PROJECT, id: "p9", name: "Home" }],
      };
    }
    return path === "/api/v1/projects/archived"
      ? { next_cursor: null, results: [ARCHIVED_SUB] }
      : one;
  };

/** Every change that asks the person first, with what goes to Todoist and what the person reads. */
export const changes: readonly Change[] = [
  change({
    answers: ok({ ...PROJECT, is_archived: true }),
    contract: archiveWholeProject,
    describe: describeArchiveWholeProject,
    expected: {
      answer: { ...PROJECT_KEPT, is_archived: true },
      line: 'Archive the Todoist project "Launch" (6XGgm6PHrGgMpCFX) of account work. The 2 projects below it go too: "Print shop", "Posters". A workspace\'s project is archived for everyone in it.',
      paths: [
        "GET /api/v1/projects/6XGgm6PHrGgMpCFX",
        "GET /api/v1/projects?limit=200",
        "POST /api/v1/projects/6XGgm6PHrGgMpCFX/archive",
      ],
    },
    found: withSubProjects(PROJECT),
    input: { ...project, sub_projects: ["Print shop", "Posters"] },
    other: withSubProjects(otherProject),
  }),
  change({
    answers: NOTHING,
    contract: deleteProject,
    describe: describeDeleteProject,
    expected: {
      answer: { id: PROJECT.id },
      line: 'Delete the Todoist project "Launch" (6XGgm6PHrGgMpCFX) of account work for good. The 3 projects below it go too: "Posters", "Print shop", "Old drafts". Every section and task goes too, for everyone who shares them.',
      paths: [
        "GET /api/v1/projects/6XGgm6PHrGgMpCFX",
        "GET /api/v1/projects?limit=200",
        "GET /api/v1/projects/archived?limit=200",
        "DELETE /api/v1/projects/6XGgm6PHrGgMpCFX",
      ],
    },
    found: withSubProjects(PROJECT),
    input: {
      ...project,
      sub_projects: ["Posters", "Print shop", "Old drafts"],
    },
    other: withSubProjects(otherProject),
  }),
  change({
    answers: NOTHING,
    contract: deleteSection,
    describe: describeDeleteSection,
    expected: {
      answer: { id: SECTION.id },
      line: 'Delete the Todoist section "Groceries" (6fFPHV272WWh3gpW) of account work for good, with all its tasks, for everyone in the project',
      paths: [
        "GET /api/v1/sections/6fFPHV272WWh3gpW",
        "DELETE /api/v1/sections/6fFPHV272WWh3gpW",
      ],
    },
    found: always(SECTION),
    input: section,
    other: always(otherSection),
  }),
  change({
    answers: NOTHING,
    contract: deleteLabel,
    describe: describeDeleteLabel,
    expected: {
      answer: { id: LABEL.id },
      line: 'Delete the Todoist label "Priority" (2147509004) of account work for good and take it off every task, shared ones too',
      paths: [
        "GET /api/v1/labels/2147509004",
        "DELETE /api/v1/labels/2147509004",
      ],
    },
    found: always(LABEL),
    input: label,
    other: always(otherLabel),
  }),
  change({
    answers: ok({ ...COMMENT, content: "Ship it" }),
    contract: updateComment,
    describe: describeUpdateComment,
    expected: {
      answer: { ...COMMENT_KEPT, content: "Ship it" },
      line: 'Change the Todoist comment "Looks good to me." (6XGgmFQrx44wfGHr) of account work to say "Ship it", for everyone who sees it',
      body: { content: "Ship it" },
      paths: [
        "GET /api/v1/comments/6XGgmFQrx44wfGHr",
        "POST /api/v1/comments/6XGgmFQrx44wfGHr",
      ],
    },
    found: always(COMMENT),
    input: { ...comment, content: "Ship it" },
    other: always(otherComment),
  }),
  change({
    answers: NOTHING,
    contract: deleteComment,
    describe: describeDeleteComment,
    expected: {
      answer: { id: COMMENT.id },
      line: 'Delete the Todoist comment "Looks good to me." (6XGgmFQrx44wfGHr) of account work for good, for everyone who sees it',
      paths: [
        "GET /api/v1/comments/6XGgmFQrx44wfGHr",
        "DELETE /api/v1/comments/6XGgmFQrx44wfGHr",
      ],
    },
    found: always(COMMENT),
    input: comment,
    other: always(otherComment),
  }),
  change({
    answers: ok(THEIRS),
    contract: assignTask,
    describe: describeAssignTask,
    expected: {
      answer: TASK_KEPT,
      line: 'Assign the Todoist task "Buy Milk" (6XGgmFVcrG5RRjVr) of account work to "Jane Doe" (7654321), whom Todoist tells',
      body: { assignee_id: 7_654_321 },
      paths: [
        "GET /api/v1/tasks/6XGgmFVcrG5RRjVr",
        "GET /api/v1/projects/6XGgm6PHrGgMpCFX/collaborators?limit=200",
        "POST /api/v1/tasks/6XGgmFVcrG5RRjVr",
      ],
    },
    found: ({ path }) =>
      path.endsWith("/collaborators") ? listed(JANE) : TASK,
    input: { ...task, assignee: { id: JANE.id, name: JANE.name } },
    other: always(otherTask),
  }),
  change({
    answers: NOTHING,
    contract: deleteTask,
    describe: describeDeleteTask,
    expected: {
      answer: { id: TASK.id },
      line: 'Delete the Todoist task "Buy Milk" (6XGgmFVcrG5RRjVr) of account work for good, with the 2 open tasks below it, for everyone who shares it',
      paths: [
        "GET /api/v1/tasks/6XGgmFVcrG5RRjVr",
        "GET /api/v1/tasks?limit=200&project_id=6XGgm6PHrGgMpCFX",
        "DELETE /api/v1/tasks/6XGgmFVcrG5RRjVr",
      ],
    },
    found: ({ path }) =>
      path === "/api/v1/tasks"
        ? { next_cursor: null, results: [TASK, ...BELOW] }
        : TASK,
    input: { ...task, sub_tasks: 2 },
    other: always(otherTask),
  }),
];
