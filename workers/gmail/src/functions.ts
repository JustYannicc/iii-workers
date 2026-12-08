// Every function the worker serves, for the worker and its tests.
import { serve } from "iii-effect";

import { cseFunctions } from "./cse.ts";
import {
  createDraftLive,
  deleteDraftLive,
  getDraftLive,
  listDraftsLive,
  sendDraftLive,
  updateDraftLive,
} from "./drafts.ts";
import {
  createFilterLive,
  deleteFilterLive,
  listFiltersLive,
} from "./filters.ts";
import { labelFunctions, listLabelsLive } from "./labels.ts";
import { mailboxFunctions } from "./mailbox.ts";
import {
  getAttachmentLive,
  getMessageLive,
  listMessagesLive,
  readMessageLive,
  readThreadLive,
  searchMessagesLive,
} from "./messages.ts";
import { modifyMessagesLive, modifyThreadsLive } from "./modify.ts";
import { preferenceFunctions } from "./preferences.ts";
import {
  cancelScheduledLive,
  createScheduledLive,
  listScheduledLive,
} from "./scheduled.ts";
import { sendAsFunctions } from "./send-as.ts";

export const functions = serve(
  listMessagesLive,
  getMessageLive,
  searchMessagesLive,
  readMessageLive,
  readThreadLive,
  getAttachmentLive,
  modifyMessagesLive,
  modifyThreadsLive,
  listLabelsLive,
  ...labelFunctions,
  createDraftLive,
  listDraftsLive,
  getDraftLive,
  updateDraftLive,
  sendDraftLive,
  deleteDraftLive,
  createScheduledLive,
  listScheduledLive,
  cancelScheduledLive,
  listFiltersLive,
  createFilterLive,
  deleteFilterLive,
  ...mailboxFunctions,
  ...preferenceFunctions,
  ...sendAsFunctions,
  ...cseFunctions
);
