// Every function the worker serves, for the worker and its tests.
import { serve } from "iii-effect";

import { createDraftLive, deleteDraftLive, sendDraftLive } from "./compose.ts";
import { listDraftsLive } from "./drafts.ts";
import {
  createFilterLive,
  deleteFilterLive,
  listFiltersLive,
} from "./filters.ts";
import { listLabelsLive } from "./labels.ts";
import {
  getAttachmentLive,
  getMessageLive,
  listMessagesLive,
  readMessageLive,
  readThreadLive,
  searchMessagesLive,
} from "./messages.ts";
import { modifyMessagesLive, modifyThreadsLive } from "./modify.ts";

export const functions = serve(
  listMessagesLive,
  getMessageLive,
  searchMessagesLive,
  readMessageLive,
  readThreadLive,
  getAttachmentLive,
  createDraftLive,
  listDraftsLive,
  sendDraftLive,
  deleteDraftLive,
  modifyMessagesLive,
  modifyThreadsLive,
  listLabelsLive,
  listFiltersLive,
  createFilterLive,
  deleteFilterLive
);
