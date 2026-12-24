// Every change that asks the person first, one row each, for approved.test.ts and request-paths.test.ts.
import type { Sent } from "connect/testing";

import {
  archiveSharedProject,
  archiveWholeProject,
  archiveWholeSection,
  assignTask,
  deleteComment,
  deleteLabel,
  deleteProject,
  deleteSection,
  deleteTask,
  describeArchiveSharedProject,
  describeArchiveWholeProject,
  describeArchiveWholeSection,
  describeAssignTask,
  describeDeleteComment,
  describeDeleteLabel,
  describeDeleteProject,
  describeDeleteSection,
  describeDeleteTask,
  describeUnarchiveSharedProject,
  describeUpdateComment,
  unarchiveSharedProject,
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
  SECTION_KEPT,
  TASK,
  TASK_KEPT,
  TEAM_PROJECT,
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

/** Two open tasks in the section, one of them below the other. */
const IN_SECTION = [
  { ...TASK, id: "in1", section_id: SECTION.id },
  { ...TASK, id: "in2", parent_id: "in1", section_id: SECTION.id },
];
const { inbox_project: _personal, parent_id: _none, ...KEPT } = PROJECT_KEPT;
const TEAM_KEPT = { ...KEPT, access: { visibility: "team" } };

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
      line: 'Archive the Todoist project "Launch" for you alone. The 2 projects below it go too: "Print shop", "Posters". What comes back comes back alone, below no other. As account "work" (6XGgm6PHrGgMpCFX)',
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
    answers: ok({ ...TEAM_PROJECT, is_archived: true }),
    contract: archiveSharedProject,
    describe: describeArchiveSharedProject,
    expected: {
      answer: { ...TEAM_KEPT, is_archived: true },
      line: 'Archive the Todoist project "Launch". It goes away for everyone in its workspace, and its people are told. As account "work" (6XGgm6PHrGgMpCFX)',
      paths: [
        "GET /api/v1/projects/6XGgm6PHrGgMpCFX",
        "POST /api/v1/projects/6XGgm6PHrGgMpCFX/archive",
      ],
    },
    found: always(TEAM_PROJECT),
    input: { ...project, visibility_now: "team" },
    other: always({ ...TEAM_PROJECT, name: "Holidays" }),
    shownWhole: ["name_now"],
  }),
  change({
    answers: ok({ ...TEAM_PROJECT }),
    contract: unarchiveSharedProject,
    describe: describeUnarchiveSharedProject,
    expected: {
      answer: TEAM_KEPT,
      line: 'Bring the archived Todoist project "Launch" back. Everyone in its workspace can see it again. As account "work" (6XGgm6PHrGgMpCFX)',
      paths: [
        "GET /api/v1/projects/6XGgm6PHrGgMpCFX",
        "POST /api/v1/projects/6XGgm6PHrGgMpCFX/unarchive",
      ],
    },
    found: always({ ...TEAM_PROJECT, is_archived: true }),
    input: { ...project, visibility_now: "team" },
    other: always({ ...TEAM_PROJECT, name: "Holidays" }),
  }),
  change({
    answers: ok({ ...SECTION, is_archived: true }),
    contract: archiveWholeSection,
    describe: describeArchiveWholeSection,
    expected: {
      answer: {
        ...SECTION_KEPT,
        completed_tasks: [
          { content: "Buy Milk", id: "in1" },
          { content: "Buy Milk", id: "in2" },
        ],
        is_archived: true,
      },
      line: 'Archive the Todoist section "Groceries" for everyone in the project. The 2 open tasks in it are completed and stay so when it comes back; whoever made, assigned or has them may be told. As account "work" (6fFPHV272WWh3gpW)',
      paths: [
        "GET /api/v1/sections/6fFPHV272WWh3gpW",
        "GET /api/v1/tasks?limit=200&project_id=6XGgm6PHrGgMpCFX",
        "POST /api/v1/sections/6fFPHV272WWh3gpW/archive",
      ],
    },
    found: ({ path }) =>
      path === "/api/v1/tasks"
        ? { next_cursor: null, results: [TASK, ...IN_SECTION] }
        : SECTION,
    input: { ...section, open_tasks: 2 },
    other: always(otherSection),
  }),
  change({
    answers: NOTHING,
    contract: deleteProject,
    describe: describeDeleteProject,
    expected: {
      answer: { id: PROJECT.id },
      line: 'Delete the Todoist project "Launch" for good, with every section and task, for everyone who shares it. The 3 projects below it go too: "Posters", "Print shop", "Old drafts". As account "work" (6XGgm6PHrGgMpCFX)',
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
      line: 'Delete the Todoist section "Groceries" for good, with all its tasks, completed ones too, for everyone in the project. As account "work" (6fFPHV272WWh3gpW)',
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
      line: 'Delete the Todoist label "Priority" for good and take it off every open task, shared ones too. As account "work" (2147509004)',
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
      answer: {
        ...COMMENT_KEPT,
        before: { content: "Looks good to me." },
        content: "Ship it",
      },
      line: 'Change the Todoist comment "Looks good to me." to say "Ship it", for everyone who sees it. As account "work" (6XGgmFQrx44wfGHr)',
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
      line: 'Delete the Todoist comment "Looks good to me." for good, for everyone who sees it. As account "work" (6XGgmFQrx44wfGHr)',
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
      line: 'Take the Todoist task "Buy Milk" from whoever has it and assign it to "Jane Doe", "jane@example.com". Todoist tells them, and maybe whoever had or made it. As account "work" (6XGgmFVcrG5RRjVr)',
      body: { assignee_id: 7_654_321 },
      paths: [
        "GET /api/v1/tasks/6XGgmFVcrG5RRjVr",
        "GET /api/v1/projects/6XGgm6PHrGgMpCFX/collaborators?limit=200",
        "POST /api/v1/tasks/6XGgmFVcrG5RRjVr",
      ],
    },
    found: ({ path }) =>
      path.endsWith("/collaborators") ? listed(JANE) : TASK,
    input: { ...task, assignee: JANE },
    other: always(otherTask),
  }),
  change({
    answers: NOTHING,
    contract: deleteTask,
    describe: describeDeleteTask,
    expected: {
      answer: { id: TASK.id },
      line: 'Delete the Todoist task "Buy Milk" for good, for everyone who shares it, with the 2 open tasks and any completed ones below it. As account "work" (6XGgmFVcrG5RRjVr)',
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
