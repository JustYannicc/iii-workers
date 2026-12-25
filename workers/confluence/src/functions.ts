// Every function the worker serves, with what they need: the settings and the site lookup.
// index.ts runs them on the engine; tests serve them with a site lookup of their own. The
// hand-written functions first, then the routes that refuse for now, then every generated one.
import { SiteLookup, sitesLayer } from "atlassian";
import { Effect, Layer } from "effect";
import { implement, serve } from "iii-effect";

import { functions as generated } from "./api.ts";
import { downloadAttachmentLive, uploadAttachmentLive } from "./attachments.ts";
import {
  createBlogPostLive,
  getBlogPostLive,
  listBlogPostsLive,
  renameBlogPostLive,
  updateBlogPostLive,
} from "./blogposts.ts";
import { BY_HAND } from "./by-hand.ts";
import {
  createCommentLive,
  createInlineCommentLive,
  listCommentsLive,
  listInlineCommentsLive,
  resolveInlineCommentLive,
} from "./comments.ts";
import { listSites } from "./contracts.ts";
import { generatedHandlers } from "./generated-handlers.ts";
import { impossible } from "./impossible.ts";
import { own } from "./own.ts";
import {
  createPageLive,
  deletePageLive,
  getPageLive,
  listPagesLive,
  listSpacesLive,
  searchContentLive,
  updatePageLive,
} from "./pages.ts";
import { routes } from "./routes.ts";
import { service } from "./service.ts";
import { preferredSite } from "./site.ts";

const listSitesLive = implement(listSites, ({ account }) =>
  Effect.gen(function* listSitesHandler() {
    const lookup = yield* SiteLookup;
    // An API token account knows only the default_site, when one is set.
    return { sites: yield* lookup.list(account, yield* preferredSite) };
  })
);

/** The hand-written functions, the routes that refuse for now, what cannot be done, and every generated one. */
export const implementations = [
  listSitesLive,
  searchContentLive,
  listSpacesLive,
  listPagesLive,
  getPageLive,
  createPageLive,
  updatePageLive,
  deletePageLive,
  listCommentsLive,
  createCommentLive,
  listInlineCommentsLive,
  createInlineCommentLive,
  resolveInlineCommentLive,
  listBlogPostsLive,
  getBlogPostLive,
  createBlogPostLive,
  renameBlogPostLive,
  updateBlogPostLive,
  uploadAttachmentLive,
  downloadAttachmentLive,
  ...own,
  ...routes,
  ...impossible,
  ...Object.values(BY_HAND).map(({ asked }) => asked.describe),
  ...generated.served,
  ...generatedHandlers,
] as const;

export const served = serve(...implementations);

export const functions = served.pipe(
  Layer.provide(sitesLayer(service, "confluence"))
);
