// Every function the backend serves.
import {
  accountsLive,
  chatLive,
  chatsLive,
  createLive,
  markReadLive,
  markUnreadLive,
  peopleLive,
  remindLive,
  startLive,
  unremindLive,
  updateLive,
} from "./chats.ts";
import { lookLive } from "./events.ts";
import {
  attachmentLive,
  deleteLive,
  editLive,
  getLive,
  listLive,
  reactLive,
  searchLive,
  sendLive,
} from "./history.ts";
import { refusals } from "./refusals.ts";

export const functions = [
  accountsLive,
  chatsLive,
  chatLive,
  startLive,
  createLive,
  updateLive,
  markReadLive,
  markUnreadLive,
  peopleLive,
  remindLive,
  unremindLive,
  listLive,
  searchLive,
  getLive,
  sendLive,
  editLive,
  deleteLive,
  reactLive,
  attachmentLive,
  lookLive,
  ...refusals,
] as const;
