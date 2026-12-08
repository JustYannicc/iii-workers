// Every handler the worker serves, in one list for index.ts and the tests.
import { apiReadLive, apiWriteLive } from "./api.ts";
import {
  createCommentLive,
  createUploadLive,
  downloadAttachmentLive,
  listCommentsLive,
} from "./conversation.ts";
import { applyMacroLive, listMacrosLive } from "./macros.ts";
import {
  createTicketLive,
  getTicketLive,
  listTicketsLive,
  updateTicketLive,
} from "./tickets.ts";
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
  applyMacroLive,
  apiReadLive,
  apiWriteLive,
] as const;
