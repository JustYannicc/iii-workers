// Every function the worker serves, with what they need: the settings and the site lookup.
// index.ts runs them on the engine; tests serve them with a site lookup of their own.
import { sitesLayer } from "atlassian";
import { Layer } from "effect";
import { serve } from "iii-effect";

import {
  createCommentLive,
  deleteCommentLive,
  listCommentsLive,
  updateCommentLive,
} from "./comments.ts";
import {
  createIssueLive,
  deleteIssueLive,
  getIssueLive,
  listTransitionsLive,
  searchIssuesLive,
  transitionIssueLive,
  updateIssueLive,
} from "./issues.ts";
import {
  listCreateFieldsLive,
  listIssueTypesLive,
  listProjectsLive,
  listSitesLive,
  searchUsersLive,
} from "./meta.ts";
import { service } from "./service.ts";

export const served = serve(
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
  searchUsersLive
);

export const functions = served.pipe(
  Layer.provide(sitesLayer(service, "jira"))
);
