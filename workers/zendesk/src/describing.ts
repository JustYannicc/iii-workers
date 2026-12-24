// The lines approval-gate shows beside a held call: one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import * as contracts from "./contracts.ts";

export const describeApiWriteLive = implementDescription(
  contracts.describeApiWrite,
  contracts.describeApiWrite.line
);
export const describeApplyMacroLive = implementDescription(
  contracts.describeApplyMacro,
  contracts.describeApplyMacro.line
);
export const describeChangePasswordLive = implementDescription(
  contracts.describeChangePassword,
  contracts.describeChangePassword.line
);
export const describeCreateApiTokenLive = implementDescription(
  contracts.describeCreateApiToken,
  contracts.describeCreateApiToken.line
);
export const describeCreateCommentLive = implementDescription(
  contracts.describeCreateComment,
  contracts.describeCreateComment.line
);
export const describeCreateOAuthClientLive = implementDescription(
  contracts.describeCreateOAuthClient,
  contracts.describeCreateOAuthClient.line
);
export const describeCreateTicketLive = implementDescription(
  contracts.describeCreateTicket,
  contracts.describeCreateTicket.line
);
export const describeCreateUploadLive = implementDescription(
  contracts.describeCreateUpload,
  contracts.describeCreateUpload.line
);
export const describeDeleteApiTokenLive = implementDescription(
  contracts.describeDeleteApiToken,
  contracts.describeDeleteApiToken.line
);
export const describeDeleteOAuthClientLive = implementDescription(
  contracts.describeDeleteOAuthClient,
  contracts.describeDeleteOAuthClient.line
);
export const describePlaceCallLive = implementDescription(
  contracts.describePlaceCall,
  contracts.describePlaceCall.line
);
export const describeRenewOAuthClientSecretLive = implementDescription(
  contracts.describeRenewOAuthClientSecret,
  contracts.describeRenewOAuthClientSecret.line
);
export const describeReplyToConversationLive = implementDescription(
  contracts.describeReplyToConversation,
  contracts.describeReplyToConversation.line
);
export const describeRevokeOAuthTokenLive = implementDescription(
  contracts.describeRevokeOAuthToken,
  contracts.describeRevokeOAuthToken.line
);
export const describeSetUpTwoFactorLive = implementDescription(
  contracts.describeSetUpTwoFactor,
  contracts.describeSetUpTwoFactor.line
);
export const describeUpdateApiTokenLive = implementDescription(
  contracts.describeUpdateApiToken,
  contracts.describeUpdateApiToken.line
);
export const describeUpdateOAuthClientLive = implementDescription(
  contracts.describeUpdateOAuthClient,
  contracts.describeUpdateOAuthClient.line
);
export const describeUpdateTicketLive = implementDescription(
  contracts.describeUpdateTicket,
  contracts.describeUpdateTicket.line
);
