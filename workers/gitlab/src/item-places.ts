// Where the parts of one merge request or issue live in the API, for the pages' reads (items/).
import { issueAt } from "./held.ts";
import { below, mrAt, projectAt } from "./requests.ts";

export const versionsAt = (project: string, iid: number) =>
  below(mrAt(project, iid), "/versions");
export const versionAt = (project: string, iid: number, version: number) =>
  below(mrAt(project, iid), "/versions/{version}", { version });
/** The comments of the account's own that it did not send. */
export const draftsAt = (project: string, iid: number) =>
  below(mrAt(project, iid), "/draft_notes");
/** The issues a merge request closes. */
export const closesAt = (project: string, iid: number) =>
  below(mrAt(project, iid), "/closes_issues");
/** The merge requests that close an issue. */
export const closedByAt = (project: string, iid: number) =>
  below(issueAt(project, iid), "/closed_by");
export const linksAt = (project: string, iid: number) =>
  below(issueAt(project, iid), "/links");
export const commitDiffAt = (project: string, commit: string) =>
  below(projectAt(project), "/repository/commits/{commit}/diff", { commit });
export const fileAt = (project: string, path: string) =>
  below(projectAt(project), "/repository/files/{path}", { path });
