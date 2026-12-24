// The lines approval-gate shows beside a held call, one function for each that asks. Each line is
// written beside its contract.
import { implementDescription } from "person-approval";

import {
  describeAcceptSuggestion,
  describeCreateComment,
  describeDeleteComment,
  describeDeleteReply,
  describeDeleteSuggestion,
  describeInsertPerson,
  describeRejectSuggestion,
  describeReplyComment,
  describeSuggestion,
  describeUpdateComment,
  describePublishDocument,
  describeRequestApproval,
  describeShareDocument,
} from "./contracts.ts";

export const describeAcceptSuggestionLive = implementDescription(
  describeAcceptSuggestion,
  describeAcceptSuggestion.line
);
export const describeCreateCommentLive = implementDescription(
  describeCreateComment,
  describeCreateComment.line
);
export const describeDeleteCommentLive = implementDescription(
  describeDeleteComment,
  describeDeleteComment.line
);
export const describeDeleteReplyLive = implementDescription(
  describeDeleteReply,
  describeDeleteReply.line
);
export const describeDeleteSuggestionLive = implementDescription(
  describeDeleteSuggestion,
  describeDeleteSuggestion.line
);
export const describeInsertPersonLive = implementDescription(
  describeInsertPerson,
  describeInsertPerson.line
);
export const describeRejectSuggestionLive = implementDescription(
  describeRejectSuggestion,
  describeRejectSuggestion.line
);
export const describeReplyCommentLive = implementDescription(
  describeReplyComment,
  describeReplyComment.line
);
export const describeSuggestionLive = implementDescription(
  describeSuggestion,
  describeSuggestion.line
);
export const describeUpdateCommentLive = implementDescription(
  describeUpdateComment,
  describeUpdateComment.line
);
export const describePublishDocumentLive = implementDescription(
  describePublishDocument,
  describePublishDocument.line
);
export const describeRequestApprovalLive = implementDescription(
  describeRequestApproval,
  describeRequestApproval.line
);
export const describeShareDocumentLive = implementDescription(
  describeShareDocument,
  describeShareDocument.line
);

export const describing = [
  describeAcceptSuggestionLive,
  describeCreateCommentLive,
  describeDeleteCommentLive,
  describeDeleteReplyLive,
  describeDeleteSuggestionLive,
  describeInsertPersonLive,
  describeRejectSuggestionLive,
  describeReplyCommentLive,
  describeSuggestionLive,
  describeUpdateCommentLive,
  describePublishDocumentLive,
  describeRequestApprovalLive,
  describeShareDocumentLive,
] as const;
