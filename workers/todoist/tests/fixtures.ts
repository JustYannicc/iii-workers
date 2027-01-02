// What the tests of the changes share: every function on a test worker with stand-ins for connect
// and approval-gate, and Todoist's answers as its reference gives them
// (https://developer.todoist.com/openapi.json: PersonalProjectOrderKeyView, SectionOrderKeyView,
// WorkspaceProjectOrderKeyView, LabelOrderKeyRestView, NoteSyncView, NotificationSyncView, ItemSyncView), ids and examples included.
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { commentChangesLive } from "../src/comment-changes.ts";
import { filtersLive } from "../src/filters.ts";
import { labelChangesLive } from "../src/label-changes.ts";
import { moves } from "../src/move.ts";
import { projectChangesLive } from "../src/project-changes.ts";
import { remindersLive } from "../src/reminders.ts";
import { sectionChangesLive } from "../src/section-changes.ts";
import { todoist } from "../src/service.ts";
import { taskChangesLive } from "../src/task-changes.ts";

/** A personal project shared with others: a real account answers `restricted` for those too. */
export const PROJECT = {
  access: { visibility: "restricted" },
  can_assign_tasks: true,
  can_comment: true,
  color: "charcoal",
  created_at: "2025-01-15T10:30:00Z",
  creator_uid: "1234567",
  default_order_key: null,
  description: "Tasks for the launch plan",
  icon: "lightbulb",
  id: "6XGgm6PHrGgMpCFX",
  inbox_project: false,
  is_archived: false,
  is_collapsed: false,
  is_deleted: false,
  is_favorite: false,
  is_frozen: false,
  is_shared: true,
  name: "Launch",
  order_key: "a0",
  parent_id: null,
  public_key: "550e8400-e29b-41d4-a716-446655440000",
  role: "READ_WRITE",
  updated_at: "2025-01-16T10:30:00Z",
  view_style: "list",
};
/** A personal project only the person is in. */
export const OWN_PROJECT = { ...PROJECT, is_shared: false };
const { inbox_project: _personal, parent_id: _none, ...SHARED } = PROJECT;
/** A workspace's project (WorkspaceProjectOrderKeyView), whose parent_id Todoist need not give. */
export const TEAM_PROJECT = {
  ...SHARED,
  access: { visibility: "team" },
  folder_id: null,
  status: "IN_PROGRESS",
  workspace_id: "123456",
};
/** The project as the worker hands it on: the contract's fields and no others. */
export const PROJECT_KEPT = {
  access: { visibility: "restricted" },
  color: "charcoal",
  description: "Tasks for the launch plan",
  id: "6XGgm6PHrGgMpCFX",
  inbox_project: false,
  is_archived: false,
  is_favorite: false,
  is_shared: true,
  name: "Launch",
  parent_id: null,
  view_style: "list",
};

export const SECTION = {
  added_at: "2025-01-15T10:30:00Z",
  archived_at: null,
  description: "Tasks for the launch plan",
  id: "6fFPHV272WWh3gpW",
  is_archived: false,
  is_collapsed: false,
  is_deleted: false,
  name: "Groceries",
  order_key: "a1V",
  project_id: "6XGgm6PHrGgMpCFX",
  updated_at: "2025-01-16T10:30:00Z",
  user_id: "1234567",
};
export const SECTION_KEPT = {
  description: "Tasks for the launch plan",
  id: "6fFPHV272WWh3gpW",
  is_archived: false,
  is_collapsed: false,
  name: "Groceries",
  order_key: "a1V",
  project_id: "6XGgm6PHrGgMpCFX",
};

export const LABEL = {
  color: "berry_red",
  id: "2147509004",
  is_favorite: false,
  name: "Priority",
  order_key: "a0",
};
export const LABEL_KEPT = {
  color: "berry_red",
  id: "2147509004",
  is_favorite: false,
  name: "Priority",
};

export const COMMENT = {
  attribution: {},
  content: "Looks good to me.",
  file_attachment: null,
  id: "6XGgmFQrx44wfGHr",
  is_deleted: false,
  posted_at: "2025-01-15T10:30:00Z",
  posted_uid: "1234567",
  reactions: { "👍": ["1234567"] },
  uids_to_notify: ["1234567"],
};
export const COMMENT_KEPT = {
  content: "Looks good to me.",
  id: "6XGgmFQrx44wfGHr",
  posted_at: "2025-01-15T10:30:00Z",
  posted_uid: "1234567",
};

export const REMINDER = {
  due: null,
  id: "6XGgmFQrx44wfGHr",
  is_deleted: false,
  is_urgent: false,
  item_id: "6XGgmFVcrG5RRjVr",
  minute_offset: 30,
  notify_uid: "1234567",
  type: "relative",
};
export const REMINDER_KEPT = {
  due: null,
  id: "6XGgmFQrx44wfGHr",
  is_urgent: false,
  minute_offset: 30,
  task_id: "6XGgmFVcrG5RRjVr",
  type: "relative",
  when: "30 minutes before the task is due",
};

/** An open task of the person's own (ItemSyncView), as the reference's example has it. */
export const TASK = {
  added_at: "2025-01-15T10:30:00Z",
  added_by_uid: "1234567",
  assigned_by_uid: null,
  checked: false,
  completed_at: null,
  content: "Buy Milk",
  description: "",
  due: null,
  id: "6XGgmFVcrG5RRjVr",
  labels: ["Food"],
  parent_id: null,
  priority: 1,
  project_id: "6XGgm6PHrGgMpCFX",
  responsible_uid: null,
  section_id: null,
  updated_at: "2025-01-16T10:30:00Z",
  user_id: "1234567",
};
/** The same task, once it is assigned to someone else. */
export const THEIRS = {
  ...TASK,
  assigned_by_uid: "1234567",
  responsible_uid: "7654321",
};
export const TASK_KEPT = {
  responsible_uid: THEIRS.responsible_uid,
  url: "https://app.todoist.com/app/task/6XGgmFVcrG5RRjVr",
  added_at: "2025-01-15T10:30:00Z",
  checked: false,
  completed_at: null,
  content: "Buy Milk",
  description: "",
  due: null,
  id: "6XGgmFVcrG5RRjVr",
  labels: ["Food"],
  parent_id: null,
  priority: 1,
  project_id: "6XGgm6PHrGgMpCFX",
  section_id: null,
  updated_at: "2025-01-16T10:30:00Z",
};

/** approval-gate with receipts, standing in: only a person's allow of a call lets it run. */
export const gate = new GateStandIn();

/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: "s_1" } };
export const SESSION = "s_1";

/** The person approves exactly this call, and the agent harness makes it. */
export const approvedCall = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  input: I
) => {
  gate.allow(contract, input, SESSION);
  return call(contract, input, fromSession);
};

/** A body as Todoist answers one. */
export type Json = typeof Schema.Json.Type;

export const ok = (body: Json): Answer => ({ body, status: 200 });
export const NOTHING: Answer = { body: null, status: 204 };

export const functions = serve(
  ...taskChangesLive,
  ...moves,
  ...projectChangesLive,
  ...sectionChangesLive,
  ...labelChangesLive,
  ...commentChangesLive,
  ...remindersLive,
  ...filtersLive,
  gate.consume
);

/** What a sign-in from today is granted. */
const GRANTED = [
  "data:read_write",
  "data:delete",
  "project:delete",
  "backups:read",
];

/** The worker with Todoist answering as `answer` says; the account is user 1234567 there. */
export const standIn = (
  answer: Answer | ((sent: Sent) => Answer),
  scopes: readonly string[] = GRANTED
) =>
  withConnect(functions, answer, {
    account: {
      identity: { id: "1234567", name: "someone@example.com" },
      scopes: [...scopes],
    },
    caller: { worker: "harness" },
    service: todoist.service,
  });
