// Every function the backend serves.
import { backendDescriptions } from "messages/backend-descriptions";

import {
  accountsLive,
  arrangeLive,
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
import {
  adminsLive,
  blockLive,
  callLive,
  forwardLive,
  leaveLive,
  locationLive,
  membersLive,
  pinLive,
  pollLive,
  profileLive,
  reportLive,
  storyLive,
  typingLive,
} from "./refusals.ts";

// Every function the hub calls answers only the hub (`yield* fromHub("beeper")`), where every rule
// a write passes is checked; a write others see asks the person's approval before that. Reminders
// are Beeper's own, called by the person; the look is this worker's own timer.
export const functions = [
  accountsLive,
  chatsLive,
  chatLive,
  startLive,
  createLive,
  updateLive,
  arrangeLive,
  markReadLive,
  markUnreadLive,
  peopleLive,
  listLive,
  searchLive,
  getLive,
  sendLive,
  editLive,
  deleteLive,
  reactLive,
  attachmentLive,
  membersLive,
  leaveLive,
  blockLive,
  typingLive,
  pinLive,
  pollLive,
  profileLive,
  callLive,
  storyLive,
  locationLive,
  adminsLive,
  reportLive,
  forwardLive,
  remindLive,
  unremindLive,
  lookLive,
  ...backendDescriptions("beeper"),
] as const;
