// Every function the worker serves, with what they need: the settings and the site lookup.
// index.ts runs them on the engine; tests serve them with a site lookup of their own. The
// hand-written functions first, then the routes that refuse for now, then every generated one.
import { sitesLayer } from "atlassian";
import { Layer } from "effect";
import { serve } from "iii-effect";

import { functions as generated } from "./api.ts";
import { downloadAttachmentLive } from "./attachments.ts";
import { BY_HAND } from "./by-hand.ts";
import {
  createCommentLive,
  deleteCommentLive,
  listCommentsLive,
  updateCommentLive,
} from "./comments.ts";
import { generatedHandlers } from "./generated-handlers.ts";
import { issueWatching } from "./issue-watch.ts";
import {
  createIssueLive,
  deleteIssueLive,
  getIssueLive,
  listTransitionsLive,
  searchIssuesLive,
  transitionIssueLive,
  updateIssueLive,
} from "./issues.ts";
import { changeItemLive, listClicksLive } from "./items/change.ts";
import { itemChoicesLive } from "./items/choices.ts";
import { listItemsLive } from "./items/list.ts";
import { itemChanges } from "./items/on-change.ts";
import { readItemLive } from "./items/read.ts";
import { itemSourcesLive } from "./items/sources.ts";
import { readLinkedItemsLive } from "./linked.ts";
import {
  listCreateFieldsLive,
  listIssueTypesLive,
  listProjectsLive,
  listSitesLive,
  searchUsersLive,
} from "./meta.ts";
import { ownThings } from "./own.ts";
import { routes } from "./routes.ts";
import { service } from "./service.ts";
import { addWorklogLive, listWorklogsLive } from "./worklogs.ts";

/** The hand-written functions, the routes that refuse for now, and every generated one. */
export const implementations = [
  listSitesLive,
  searchIssuesLive,
  getIssueLive,
  createIssueLive,
  updateIssueLive,
  deleteIssueLive,
  listTransitionsLive,
  transitionIssueLive,
  listCommentsLive,
  createCommentLive,
  updateCommentLive,
  deleteCommentLive,
  listProjectsLive,
  listIssueTypesLive,
  listCreateFieldsLive,
  searchUsersLive,
  listWorklogsLive,
  addWorklogLive,
  downloadAttachmentLive,
  ...ownThings,
  readLinkedItemsLive,
  itemSourcesLive,
  listItemsLive,
  readItemLive,
  itemChoicesLive,
  changeItemLive,
  listClicksLive,
  ...routes,
  ...Object.values(BY_HAND).map(({ asked }) => asked.describe),
  ...generated.served,
  ...generatedHandlers,
] as const;

export const served = serve(...implementations);

/** Everything served, with what has a clock of its own: the watch of one issue, and the event for pages. */
export const functions = Layer.mergeAll(
  served,
  issueWatching.layer,
  itemChanges
).pipe(Layer.provide(sitesLayer(service, "jira")));
