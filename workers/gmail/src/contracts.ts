// What the worker offers: ids, typed input and output, typed failures, one import for callers
// (`gmail/contracts`). Every function takes `account`, the name of a connected Google account;
// without it the default account is used, or, for a search and the labels, every connected one.
// Each group of functions has a file of its own.
import { removalCosts } from "connect/removal-costs";
import { accountRemoved } from "removed-accounts/contract";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { AsksFirst, FieldNotTaken, NotWhatWasApproved } from "./asks.ts";

/** Deletes what is kept about removed accounts: sends, snoozes and how far their mail was read. */
export const onAccountRemoved = accountRemoved("gmail");
/** What of them would end, for connect's Remove dialog. */
export const accountRemovalCosts = removalCosts("gmail");
export {
  Compose,
  createDraft,
  deleteDraft,
  DraftNotFound,
  InvalidMessage,
  MessageSent,
  MOST_RAW_BYTES,
  sendDraft,
  TooLarge,
  updateDraft,
} from "./compose-contracts.ts";
export {
  MessageChanged,
  messageChanged,
  MessageReceived,
  messageReceived,
} from "./event-contracts.ts";
export {
  createFilter,
  deleteFilter,
  Filter,
  listFilters,
} from "./filter-contracts.ts";
export {
  createCseIdentity,
  createCseKeyPair,
  CseIdentity,
  CseKeyPair,
  deleteCseIdentity,
  disableCseKeyPair,
  enableCseKeyPair,
  getCseIdentity,
  getCseKeyPair,
  listCseIdentities,
  listCseKeyPairs,
  obliterateCseKeyPair,
  updateCseIdentity,
} from "./cse-contracts.ts";
export {
  createLabel,
  deleteLabel,
  LabelMade,
  updateLabel,
} from "./label-contracts.ts";
export {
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
  AutoForwarding,
  ForwardingAddress,
  getAutoForwarding,
  getForwardingAddress,
  getImap,
  getLanguage,
  getPop,
  getVacation,
  Imap,
  Language,
  listForwardingAddresses,
  Pop,
  updateImap,
  updateLanguage,
  updatePop,
  updateVacation,
  Vacation,
} from "./preference-contracts.ts";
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
  blockSender,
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
  createScheduled,
  InvalidTime,
  listScheduled,
  Scheduled,
  ScheduleNotFound,
} from "./scheduled-contracts.ts";
export {
  deleteSmime,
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
export {
  ConflictingChanges,
  LabelNotFound,
  modifyMessages,
  modifyThreads,
} from "./modify-contracts.ts";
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
