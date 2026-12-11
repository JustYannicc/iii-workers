// The handlers of what Confluence's API does not offer this worker yet: each fails with
// NotOffered, saying why and naming the route that will offer it, so a caller learns of the gap
// instead of meeting silence. Nothing is sent. The wide event names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  editWhiteboard,
  exportPage,
  exportSpace,
  getAdminKey,
  getUserEmails,
  listNotifications,
  listRecent,
  NotOffered,
  setAdminKey,
  setDatabaseEntry,
  setPersonalSettings,
  setPublicLink,
  setReaction,
  sharePage,
  spaceAnalytics,
  unarchivePage,
  updateFolder,
} from "./contracts.ts";
import type { OfferedFailure } from "./contracts.ts";

/** iii's browser worker on Confluence's own page, signed in as the account. */
const BROWSER =
  "iii's browser worker on Confluence's own page, with the account signed in to Atlassian in the browser worker's profile (a person signs in there once; nothing here signs in)";

/**
 * An Atlassian API token. Connect sends one as basic auth (api_key with in: basic), but a suite has
 * one sign-in kind, and the Atlassian suite's is OAuth.
 */
const TOKEN =
  "an API token account of the Atlassian suite, once connect lets a suite take either a sign-in or an API token (api_key with in: basic) per account; connect sends such a token already, but a suite has one sign-in kind and the Atlassian suite's is OAuth";

export const refuse = <I, O>(
  contract: FunctionSpec<I, O, typeof OfferedFailure.Type>,
  capability: string,
  reason: string,
  route: string
) =>
  implement(contract, () =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      log.set({ not_offered: capability });
      return yield* new NotOffered({ capability, reason, route });
    })
  );

export const routes = [
  refuse(
    exportPage,
    "export a page as PDF or Word",
    "Confluence's REST APIs do not export to PDF or Word; the export is the web app's own. Its HTML export view is offered now: api::get-page-by-id with body-format export_view.",
    `${BROWSER}: the page's ••• menu > Export > Export to PDF, or Export to Word, then the file it downloads.`
  ),
  refuse(
    exportSpace,
    "export a space",
    "Confluence's REST APIs do not export a space.",
    `${BROWSER}: Space settings > Export space, then the file it builds.`
  ),
  refuse(
    unarchivePage,
    "restore an archived page",
    "The API archives pages (api-v1::archive-pages) but documents no way back.",
    `${BROWSER}: Space > Archived pages > Restore.`
  ),
  refuse(
    sharePage,
    "share a page",
    "Confluence's REST APIs do not offer the Share button's notice. A mention does tell them: an ac:link to the person in a storage-format body, through confluence::api::create-footer-comment or confluence::pages::update with storage.",
    `${BROWSER}: the page's Share button, people and a note, Share.`
  ),
  refuse(
    setPublicLink,
    "a public link",
    "Confluence's REST APIs do not offer public links.",
    `${BROWSER}: Share > Public link, where a site admin allows them.`
  ),
  refuse(
    setReaction,
    "likes and reactions",
    "Confluence's REST APIs say who liked a page, blog post or comment, but do not like or react.",
    `${BROWSER}: the like button or the emoji picker under the page or comment.`
  ),
  refuse(
    listNotifications,
    "notifications",
    "Atlassian's notification list has no public API.",
    `${BROWSER}: the bell, read as the page shows it.`
  ),
  refuse(
    listRecent,
    "recently viewed and worked on",
    "Confluence's REST APIs keep no list of what a person viewed. Worked on is close through CQL (contributor = currentUser() ORDER BY lastmodified DESC), starred through CQL favourite = currentUser(), drafts through api::get-pages with status draft.",
    `${BROWSER}: Home > Recent, read as the page shows it.`
  ),
  refuse(
    editWhiteboard,
    "edit a whiteboard",
    "Confluence's REST APIs make, read, move and delete whiteboards, but not what is drawn on them.",
    `${BROWSER}: the whiteboard's canvas, with the change made as a person would.`
  ),
  refuse(
    setDatabaseEntry,
    "change a database's entries",
    "Confluence's REST APIs read a database's fields, views and entries (still experimental), but do not write entries.",
    `${BROWSER}: the database's table, a row added or its cells changed.`
  ),
  refuse(
    updateFolder,
    "rename or move a folder",
    "Confluence's REST APIs make, read and delete folders, but offer no update.",
    `${BROWSER}: the folder's ••• menu in the page tree > Rename, or dragged to its new place.`
  ),
  refuse(
    spaceAnalytics,
    "space analytics",
    "Confluence's REST APIs count one page's views and viewers (api-v1::get-views, api-v1::get-viewers), not a space's.",
    `${BROWSER}: Space > Analytics, read as the page shows it.`
  ),
  refuse(
    setPersonalSettings,
    "personal settings",
    "Confluence's REST APIs do not offer a person's notification, language, time zone or editor settings.",
    `${BROWSER}: Profile > Settings.`
  ),
  refuse(
    getUserEmails,
    "email addresses",
    "Atlassian offers this lookup to basic authentication only; a signed-in account is refused it.",
    `${TOKEN}: GET /wiki/rest/api/user/email, or /email/bulk for several.`
  ),
  refuse(
    getAdminKey,
    "the admin key",
    "Atlassian offers the admin key to basic authentication only; a signed-in account is refused it.",
    `${TOKEN}: GET /wiki/api/v2/admin-key.`
  ),
  refuse(
    setAdminKey,
    "take or give up the admin key",
    "Atlassian offers the admin key to basic authentication only; a signed-in account is refused it.",
    `${TOKEN}: POST /wiki/api/v2/admin-key with durationInMinutes, or DELETE it.`
  ),
] as const;
