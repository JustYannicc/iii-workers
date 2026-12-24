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
  getOriginalLive,
  listMessagesLive,
  readMessageLive,
  readThreadLive,
  searchMessagesLive,
} from "./messages.ts";
import { modifyMessagesLive, modifyThreadsLive } from "./modify.ts";
import { preferenceFunctions } from "./preferences.ts";
import { refusalFunctions } from "./refusals.ts";
import {
  cancelScheduledLive,
  createScheduledLive,
  listScheduledLive,
} from "./scheduled.ts";
import { sendAsFunctions, updateSendAsLive } from "./send-as.ts";
import {
  blockSenderLive,
  listBlockedLive,
  unblockSenderLive,
  unsubscribeLive,
} from "./senders.ts";
import {
  cancelSnoozedLive,
  createSnoozedLive,
  listSnoozedLive,
} from "./snooze.ts";
import { describeReportSpamLive, reportSpamLive } from "./spam.ts";

export const functions = serve(
  listMessagesLive,
  getMessageLive,
  getOriginalLive,
  searchMessagesLive,
  readMessageLive,
  readThreadLive,
  getAttachmentLive,
  modifyMessagesLive,
  modifyThreadsLive,
  reportSpamLive,
  describeReportSpamLive,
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
  createSnoozedLive,
  listSnoozedLive,
  cancelSnoozedLive,
  listFiltersLive,
  createFilterLive,
  deleteFilterLive,
  ...mailboxFunctions,
  ...preferenceFunctions,
  ...sendAsFunctions,
  updateSendAsLive,
  ...cseFunctions,
  blockSenderLive,
  listBlockedLive,
  unblockSenderLive,
  unsubscribeLive,
  ...refusalFunctions
);
