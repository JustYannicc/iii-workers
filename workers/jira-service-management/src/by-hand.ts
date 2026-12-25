// The functions written by hand that ask, by their ids without the worker's name.
import * as asked from "./contracts/asked.ts";
import * as marks from "./marks/by-hand.ts";

export const BY_HAND = {
  "approvals::answer": {
    asked: asked.answerApprovalAsked,
    mark: marks.answerApprovalMark,
  },
  "attachments::add": {
    asked: asked.addAttachmentsAsked,
    mark: marks.addAttachmentsMark,
  },
  "comments::create": {
    asked: asked.createCommentAsked,
    mark: marks.createCommentMark,
  },
  "customers::add": {
    asked: asked.addCustomersAsked,
    mark: marks.addCustomersMark,
  },
  "customers::create": {
    asked: asked.createCustomerAsked,
    mark: marks.createCustomerMark,
  },
  "requests::create": {
    asked: asked.createRequestAsked,
    mark: marks.createRequestMark,
  },
  "requests::transition": {
    asked: asked.transitionRequestAsked,
    mark: marks.transitionRequestMark,
  },
} as const;
