// Every function the backend serves.
import { onlyFromHub } from "messages/hub-only";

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

// The backend's functions answer only the messages hub, where every rule a write passes is
// checked. Reminders are Beeper's own, called by the person; the look is this worker's own timer.
const hubOnly = onlyFromHub("beeper");

export const functions = [
  hubOnly(accountsLive),
  hubOnly(chatsLive),
  hubOnly(chatLive),
  hubOnly(startLive),
  hubOnly(createLive),
  hubOnly(updateLive),
  hubOnly(markReadLive),
  hubOnly(markUnreadLive),
  hubOnly(peopleLive),
  hubOnly(listLive),
  hubOnly(searchLive),
  hubOnly(getLive),
  hubOnly(sendLive),
  hubOnly(editLive),
  hubOnly(deleteLive),
  hubOnly(reactLive),
  hubOnly(attachmentLive),
  hubOnly(membersLive),
  hubOnly(leaveLive),
  hubOnly(blockLive),
  hubOnly(typingLive),
  hubOnly(pinLive),
  hubOnly(pollLive),
  hubOnly(profileLive),
  hubOnly(callLive),
  hubOnly(storyLive),
  hubOnly(locationLive),
  hubOnly(adminsLive),
  hubOnly(reportLive),
  hubOnly(forwardLive),
  remindLive,
  unremindLive,
  lookLive,
] as const;
