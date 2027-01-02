// What the worker offers: a layer over a person's past conversations with AI assistants. Each
// assistant is a source, a worker of its own (`chat-history-<source>`, ChatGPT's is
// `chat-history-chatgpt`) that hands its conversations to this index; search, read and list
// cover every source at once. Other workers import these contracts
// (`import { search } from "chat-history/contracts"`), and a source defines its own with
// `sourceContracts`.
export {
  ActionResult,
  archive,
  archiveAll,
  continueConversation,
  continuing,
  deleting,
  deletingAll,
  moving,
  sharing,
  unsharing,
  deleteAll,
  describeContinue,
  describeDelete,
  describeDeleteAll,
  describeMove,
  describeShare,
  describeUnshare,
  EXPORT_ONLY,
  move,
  remove,
  rename,
  share,
  sharedLinks,
  unarchive,
  unshare,
} from "./contracts/assistant.ts";
export {
  ConversationsChanged,
  embed,
  forget,
  forgetAll,
  importConversations,
  ingestAdd,
  ingestBegin,
  ingestFinish,
  onConversationsChanged,
} from "./contracts/changing.ts";
export {
  ImportFailed,
  ImportGone,
  InvalidDate,
  MeaningUnavailable,
  NeedsAnotherRoute,
  NoSource,
  NotFound,
  NoWords,
  OlderExport,
  PageTooLarge,
} from "./contracts/failures.ts";
export { list, read, search, status } from "./contracts/reading.ts";
export {
  Action,
  ConversationInfo,
  Count,
  Hit,
  ImportResult,
  Incoming,
  MEANING_OFF,
  Message,
  NotKept,
  optional,
  Retrieval,
  SearchMode,
  SourceDescription,
  SourceName,
  Time,
  When,
} from "./contracts/shapes.ts";
export { ImportInput, sourceContracts } from "./contracts/source.ts";
