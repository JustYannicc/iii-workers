// What the person approving a write in their name reads: approval-gate calls `<id>::describe` with
// the held call's arguments and shows the one line it answers (person-approval). Each changes
// nothing. The lines themselves are in approval.ts.
import { describeContract } from "person-approval/contract";

import { choosePaymentMethod } from "./account.ts";
import {
  block,
  createComment,
  deleteComment,
  sendChat,
  sendMessage,
  setLike,
  unblock,
  updateComment,
} from "./social.ts";
import {
  buy,
  cancelMembership,
  changeTier,
  giftMembership,
  joinMembership,
  pay,
} from "./writes.ts";

export const describeJoinMembership = describeContract(joinMembership);
export const describeChangeTier = describeContract(changeTier);
export const describeCancelMembership = describeContract(cancelMembership);
export const describePay = describeContract(pay);
export const describeBuy = describeContract(buy);
export const describeGiftMembership = describeContract(giftMembership);
export const describeChoosePaymentMethod =
  describeContract(choosePaymentMethod);
export const describeCreateComment = describeContract(createComment);
export const describeUpdateComment = describeContract(updateComment);
export const describeDeleteComment = describeContract(deleteComment);
export const describeSetLike = describeContract(setLike);
export const describeSendMessage = describeContract(sendMessage);
export const describeSendChat = describeContract(sendChat);
export const describeBlock = describeContract(block);
export const describeUnblock = describeContract(unblock);
