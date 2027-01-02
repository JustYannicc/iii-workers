// What the worker offers: ids, typed input and output, typed failures, one import for callers
// (`gmail/contracts`). Every function takes `account`, the name of a connected Google account;
// without it the default account is used, or, for a search and the labels, every connected one.
// Each group of functions has a file of its own.
import { beforeRemoval, removalCosts } from "connect/removal-costs";
import { accountRemoved } from "removed-accounts/contract";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export {
  AsksFirst,
  FieldNotKnown,
  FieldNotTaken,
  NotWhatWasApproved,
} from "./asks.ts";

/** Deletes what is kept about removed accounts: sends, snoozes and how far their mail was read. */
export const onAccountRemoved = accountRemoved("gmail");
/** What of them would end, for connect's Remove dialog. */
export const accountRemovalCosts = removalCosts("gmail");
/** Puts its snoozed conversations back in the inbox, for connect, before it removes the account. */
export const beforeAccountRemoval = beforeRemoval("gmail");
export {
  Compose,
  createDraft,
  DraftNotFound,
  HasHiddenParts,
  InvalidMessage,
  MessageSent,
  MOST_RAW_BYTES,
  FormattingGoes,
  NotHandedBack,
  NotKept,
  TooLarge,
  updateDraft,
} from "./compose-contracts.ts";
export {
  describeUpdateAnyDraft,
  updateAnyDraft,
} from "./draft-change-contracts.ts";
export {
  blockSender,
  deleteDraft,
  deleteLabel,
  deleteSmime,
  describeBlockSender,
  describeDeleteDraft,
  describeDeleteLabel,
  describeDeleteSmime,
  describeObliterateCseKeyPair,
  obliterateCseKeyPair,
} from "./delete-contracts.ts";
export { createFilter, deleteFilter, listFilters } from "./filter-contracts.ts";
export {
  createAnyFilter,
  deleteForwardingFilter,
  describeCreateAnyFilter,
  describeDeleteForwardingFilter,
} from "./filter-asks-contracts.ts";
export { Filter } from "./filter-shapes.ts";
export {
  MessageChanged,
  messageChanged,
  MessageReceived,
  messageReceived,
} from "./event-contracts.ts";
export {
  createCseIdentity,
  describeCreateCseIdentity,
  describeUpdateCseIdentity,
  updateCseIdentity,
} from "./cse-asks-contracts.ts";
export { CseIdentity, CseKeyPair } from "./cse-shapes.ts";
export { onScheduledNotSent } from "./scheduled-event-contracts.ts";
export {
  createCseKeyPair,
  deleteCseIdentity,
  disableCseKeyPair,
  enableCseKeyPair,
  getCseIdentity,
  getCseKeyPair,
  listCseIdentities,
  listCseKeyPairs,
} from "./cse-contracts.ts";
export { createLabel, LabelMade, updateLabel } from "./label-contracts.ts";
export {
  describeImportMessage,
  describeStartWatch,
  getProfile,
  History,
  importMessage,
  insertMessage,
  listHistory,
  listThreads,
  Profile,
  startWatch,
  stopWatch,
  Watching,
} from "./mailbox-contracts.ts";
export {
  getAutoForwarding,
  getForwardingAddress,
  getImap,
  getLanguage,
  getPop,
  getVacation,
  listForwardingAddresses,
  turnOffVacation,
  updateImap,
  updateLanguage,
  updatePop,
} from "./preference-contracts.ts";
export {
  AutoForwarding,
  ForwardingAddress,
  Imap,
  Language,
  Pop,
  Vacation,
} from "./setting-shapes.ts";
export {
  describeUpdateAnyImap,
  describeUpdateAnyPop,
  describeUpdateVacation,
  updateAnyImap,
  updateAnyPop,
  updateVacation,
} from "./setting-asks-contracts.ts";
export { NotOffered } from "./not-offered.ts";
export {
  checkMailFrom,
  createDelegate,
  createForwardingAddress,
  createSendAs,
  deleteDelegate,
  deleteForever,
  deleteForwardingAddress,
  deleteSendAs,
  describeCheckMailFrom,
  describeCreateDelegate,
  describeCreateForwardingAddress,
  describeCreateSendAs,
  describeDeleteDelegate,
  describeDeleteForever,
  describeDeleteForwardingAddress,
  describeDeleteSendAs,
  describeEmptySpam,
  describeEmptyTrash,
  describeReportPhishing,
  describeSaveTemplate,
  describeSendConfidential,
  describeUpdateAutoForwarding,
  describeVerifySendAs,
  Display,
  emptySpam,
  emptyTrash,
  getDisplay,
  getStorage,
  listDelegates,
  listTemplates,
  muteThread,
  reportPhishing,
  saveTemplate,
  sendConfidential,
  updateAutoForwarding,
  updateDisplay,
  verifySendAs,
} from "./refusal-contracts.ts";
export {
  describeUnsubscribe,
  howToUnsubscribe,
  listBlocked,
  unblockSender,
  unsubscribe,
} from "./sender-contracts.ts";
export {
  cancelSnoozed,
  createSnoozed,
  listSnoozed,
  Snoozed,
} from "./snooze-contracts.ts";
export {
  cancelScheduled,
  InvalidTime,
  listScheduled,
  Scheduled,
  ScheduleNotFound,
} from "./scheduled-contracts.ts";
export {
  describeUpdateSendAs,
  getSendAs,
  getSmime,
  insertSmime,
  listSendAs,
  listSmime,
  SendAs,
  setDefaultSmime,
  SmimeInfo,
  updateSendAs,
} from "./send-as-contracts.ts";
export { ConflictingChanges, LabelNotFound } from "./label-failures.ts";
export { modifyMessages, modifyThreads } from "./modify-contracts.ts";
export {
  createScheduled,
  describeCreateScheduled,
  describeSendDraft,
  sendDraft,
} from "./draft-send-contracts.ts";
export { describeSendMessage, sendMessage } from "./send-mail-contracts.ts";
export { Deletable } from "./deletable.ts";
export { Sendable } from "./sendable.ts";
export { describeReportSpam, reportSpam } from "./spam-contracts.ts";

export {
  Attachment,
  getAttachment,
  getDraft,
  getMessage,
  getOriginal,
  Label,
  listDrafts,
  listLabels,
  listMessages,
  Message,
  MessageRef,
  readMessage,
  ReadMessage,
  readThread,
  searchMessages,
} from "./message-contracts.ts";
export { AccountChanged } from "./whose.ts";
export {
  lookAtThreads,
  threadEvent,
  threadWatchStatus,
  unwatchThread,
  watchThread,
} from "./thread-watch-contracts.ts";
