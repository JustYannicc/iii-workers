// What each generated write of Jira does in a person's name, one entry each, by area. A write
// Atlassian adds has none, and the worker, its tests and `pnpm check:worker` stop until it does.
import { bulkEdit } from "./marks/bulk-edit.ts";
import { issues } from "./marks/issues.ts";
import { choices } from "./marks/options.ts";
import { own } from "./marks/own.ts";
import { planning } from "./marks/planning.ts";
import { projects } from "./marks/projects.ts";
import type { JiraMarks } from "./marks/refusing.ts";
import { sharedSetup } from "./marks/shared-setup.ts";
import { sharedViews } from "./marks/shared-views.ts";
import { talk } from "./marks/talk.ts";
import { unshowable } from "./marks/unshowable.ts";

export const marks: JiraMarks = {
  ...bulkEdit,
  ...choices,
  ...issues,
  ...own,
  ...planning,
  ...projects,
  ...sharedSetup,
  ...sharedViews,
  ...talk,
  ...unshowable,
};
