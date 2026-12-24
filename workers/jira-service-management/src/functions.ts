// Every function the worker serves, with what they need: the settings and the site lookup.
// index.ts runs them on the engine; tests serve them with a site lookup of their own. The
// hand-written ones, Assets, the routes not built yet, what cannot be done, and every generated
// operation.
import { SiteLookup, sitesLayer } from "atlassian";
import { Effect, Layer } from "effect";
import { implement, serve } from "iii-effect";

import { functions as generated } from "./api.ts";
import { answerApprovalLive, listApprovalsLive } from "./approvals.ts";
import { searchAssetsLive } from "./assets.ts";
import { addAttachmentsLive, downloadAttachmentLive } from "./attachments.ts";
import { BY_HAND } from "./by-hand.ts";
import { createCommentLive, listCommentsLive } from "./comments.ts";
import { listSites } from "./contracts/requests.ts";
import { addCustomersLive, createCustomerLive } from "./customers.ts";
import {
  listRequestFieldsLive,
  listRequestTypesLive,
  listServiceDesksLive,
} from "./desks.ts";
import { generatedHandlers } from "./generated-handlers.ts";
import { impossible } from "./impossible.ts";
import {
  createRequestLive,
  getRequestLive,
  listRequestsLive,
  listTransitionsLive,
  transitionRequestLive,
} from "./requests.ts";
import { routes } from "./routes.ts";
import { IDENTIFYING, service } from "./service.ts";
import { preferredSite } from "./site.ts";

const listSitesLive = implement(listSites, ({ account }) =>
  Effect.gen(function* listSitesHandler() {
    const lookup = yield* SiteLookup;
    // An API token account knows only the default_site, when one is set.
    return { sites: yield* lookup.list(account, yield* preferredSite) };
  })
);

/** Everything the worker serves, but for its settings. */
export const implementations = [
  listSitesLive,
  listServiceDesksLive,
  listRequestTypesLive,
  listRequestFieldsLive,
  listRequestsLive,
  getRequestLive,
  createRequestLive,
  listCommentsLive,
  createCommentLive,
  listTransitionsLive,
  transitionRequestLive,
  listApprovalsLive,
  answerApprovalLive,
  createCustomerLive,
  addCustomersLive,
  searchAssetsLive,
  addAttachmentsLive,
  downloadAttachmentLive,
  ...routes,
  ...impossible,
  ...Object.values(BY_HAND).map(({ asked }) => asked.describe),
  ...generated.served,
  ...generatedHandlers,
] as const;

export const served = serve(...implementations);

// Service Management lives on the Jira site, so its sites are found as Jira's: those granted one
// of its own scopes.
export const functions = served.pipe(
  Layer.provide(sitesLayer(service, "jira", IDENTIFYING))
);
