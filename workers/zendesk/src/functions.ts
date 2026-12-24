// Every handler the worker serves, in one list for index.ts and the tests.
import { apiReadLive, apiWriteLive } from "./api.ts";
import { downloadAttachmentLive, listCommentsLive } from "./conversation.ts";
import {
  deleteApiTokenLive,
  deleteOAuthClientLive,
  listApiTokensLive,
  listOAuthClientsLive,
  listOAuthTokensLive,
  revokeOAuthTokenLive,
  updateApiTokenLive,
  updateOAuthClientLive,
} from "./credentials.ts";
import * as describing from "./describing.ts";
import { applyMacroLive, listMacrosLive, previewMacroLive } from "./macros.ts";
import { plannedLive } from "./planned.ts";
import {
  createCommentLive,
  createTicketLive,
  createUploadLive,
  updateTicketLive,
} from "./ticket-changes.ts";
import { getTicketLive, listTicketsLive } from "./tickets.ts";
import {
  getMeLive,
  getUserLive,
  listTicketFieldsLive,
  listViewsLive,
  searchLive,
  viewTicketsLive,
} from "./workspace.ts";

export const functions = [
  getMeLive,
  listTicketsLive,
  getTicketLive,
  createTicketLive,
  updateTicketLive,
  listCommentsLive,
  createCommentLive,
  downloadAttachmentLive,
  createUploadLive,
  searchLive,
  listViewsLive,
  viewTicketsLive,
  getUserLive,
  listTicketFieldsLive,
  listMacrosLive,
  previewMacroLive,
  applyMacroLive,
  apiReadLive,
  apiWriteLive,
  listApiTokensLive,
  deleteApiTokenLive,
  listOAuthClientsLive,
  deleteOAuthClientLive,
  listOAuthTokensLive,
  revokeOAuthTokenLive,
  updateApiTokenLive,
  updateOAuthClientLive,
  ...plannedLive,
  ...Object.values(describing),
] as const;
