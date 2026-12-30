// Every function the backend serves. Every one the hub calls answers only the hub (`fromHub`),
// where every rule a write passes is checked, the person's approval of a write others see included
// (`approvedBy`). The sign-in steps answer only connect (`fromConnect`); the look is this worker's
// own timer. The account check is for the machine's verify.
import { accountCheckLive } from "./account.ts";
import { lookLive } from "./look.ts";
import {
  accountsLive,
  attachmentLive,
  chatLive,
  chatsLive,
  getLive,
  listLive,
  peopleLive,
  searchLive,
} from "./reads.ts";
import {
  adminsLive,
  arrangeLive,
  blockLive,
  callLive,
  createLive,
  forwardLive,
  leaveLive,
  locationLive,
  markUnreadLive,
  membersLive,
  pinLive,
  pollLive,
  profileLive,
  reportLive,
  startLive,
  storyLive,
  typingLive,
  updateLive,
} from "./refusals.ts";
import { availableLive } from "./sign-in-available.ts";
import { bringLive, dropBroughtLive } from "./sign-in-bring.ts";
import { checkLive } from "./sign-in-check.ts";
import { confirmLive } from "./sign-in-confirm.ts";
import { cancelLive, forgetLive, stepLive } from "./sign-in.ts";
import {
  deleteLive,
  editLive,
  markReadLive,
  reactLive,
  sendLive,
} from "./writes.ts";

export const functions = [
  accountsLive,
  chatsLive,
  chatLive,
  listLive,
  getLive,
  searchLive,
  peopleLive,
  attachmentLive,
  sendLive,
  editLive,
  deleteLive,
  reactLive,
  markReadLive,
  markUnreadLive,
  arrangeLive,
  startLive,
  createLive,
  updateLive,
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
  stepLive,
  bringLive,
  dropBroughtLive,
  confirmLive,
  cancelLive,
  forgetLive,
  availableLive,
  checkLive,
  lookLive,
  accountCheckLive,
] as const;
