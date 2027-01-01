// Every function the worker serves, for the worker and its tests.
import { serve } from "iii-effect";

import { cseFunctions } from "./cse.ts";
import { deleteFunctions } from "./deletes.ts";
import { draftChangeFunctions } from "./draft-changes.ts";
import {
  createDraftLive,
  describeSendDraftLive,
  getDraftLive,
  listDraftsLive,
  sendDraftLive,
} from "./drafts.ts";
import { filterFunctions } from "./filters.ts";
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
import { onScheduledNotSentLive } from "./scheduled-tell.ts";
import {
  cancelScheduledLive,
  createScheduledLive,
  describeCreateScheduledLive,
  listScheduledLive,
} from "./scheduled.ts";
import {
  describeUpdateSendAsLive,
  sendAsFunctions,
  updateSendAsLive,
} from "./send-as.ts";
import { sendMailFunctions } from "./send-mail.ts";
import { senderFunctions } from "./senders.ts";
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
  ...deleteFunctions,
  createDraftLive,
  listDraftsLive,
  getDraftLive,
  ...draftChangeFunctions,
  sendDraftLive,
  describeSendDraftLive,
  ...sendMailFunctions,
  createScheduledLive,
  describeCreateScheduledLive,
  onScheduledNotSentLive,
  listScheduledLive,
  cancelScheduledLive,
  createSnoozedLive,
  listSnoozedLive,
  cancelSnoozedLive,
  ...filterFunctions,
  ...mailboxFunctions,
  ...preferenceFunctions,
  ...sendAsFunctions,
  updateSendAsLive,
  describeUpdateSendAsLive,
  ...cseFunctions,
  ...senderFunctions,
  ...refusalFunctions
);
