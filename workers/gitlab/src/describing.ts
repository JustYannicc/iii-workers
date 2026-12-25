// The lines approval-gate shows beside a held call: one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import * as contracts from "./contracts.ts";

export const describeApiLive = implementDescription(
  contracts.describeApi,
  contracts.describeApi.line
);
export const describeApproveMrAnyLive = implementDescription(
  contracts.describeApproveMrAny,
  contracts.describeApproveMrAny.line
);
export const describeCancelJobAnyLive = implementDescription(
  contracts.describeCancelJobAny,
  contracts.describeCancelJobAny.line
);
export const describeCancelPipelineAnyLive = implementDescription(
  contracts.describeCancelPipelineAny,
  contracts.describeCancelPipelineAny.line
);
export const describeChangePasswordLive = implementDescription(
  contracts.describeChangePassword,
  contracts.describeChangePassword.line
);
export const describeCloseIssueAnyLive = implementDescription(
  contracts.describeCloseIssueAny,
  contracts.describeCloseIssueAny.line
);
export const describeCommentIssueAnyLive = implementDescription(
  contracts.describeCommentIssueAny,
  contracts.describeCommentIssueAny.line
);
export const describeCommentMrAnyLive = implementDescription(
  contracts.describeCommentMrAny,
  contracts.describeCommentMrAny.line
);
export const describeCommitFilesAnyLive = implementDescription(
  contracts.describeCommitFilesAny,
  contracts.describeCommitFilesAny.line
);
export const describeCreateBranchAnyLive = implementDescription(
  contracts.describeCreateBranchAny,
  contracts.describeCreateBranchAny.line
);
export const describeCreateIssueAnyLive = implementDescription(
  contracts.describeCreateIssueAny,
  contracts.describeCreateIssueAny.line
);
export const describeCreateMrAnyLive = implementDescription(
  contracts.describeCreateMrAny,
  contracts.describeCreateMrAny.line
);
export const describeCreateTokenLive = implementDescription(
  contracts.describeCreateToken,
  contracts.describeCreateToken.line
);
export const describeCreateUploadLive = implementDescription(
  contracts.describeCreateUpload,
  contracts.describeCreateUpload.line
);
export const describeDeleteBranchLive = implementDescription(
  contracts.describeDeleteBranch,
  contracts.describeDeleteBranch.line
);
export const describeDeleteVariableLive = implementDescription(
  contracts.describeDeleteVariable,
  contracts.describeDeleteVariable.line
);
export const describeEditIssueAnyLive = implementDescription(
  contracts.describeEditIssueAny,
  contracts.describeEditIssueAny.line
);
export const describeEditMrAnyLive = implementDescription(
  contracts.describeEditMrAny,
  contracts.describeEditMrAny.line
);
export const describeJobTerminalLive = implementDescription(
  contracts.describeJobTerminal,
  contracts.describeJobTerminal.line
);
export const describeMergeMrLive = implementDescription(
  contracts.describeMergeMr,
  contracts.describeMergeMr.line
);
export const describePlayJobLive = implementDescription(
  contracts.describePlayJob,
  contracts.describePlayJob.line
);
export const describeReplyMrAnyLive = implementDescription(
  contracts.describeReplyMrAny,
  contracts.describeReplyMrAny.line
);
export const describeRetryJobAnyLive = implementDescription(
  contracts.describeRetryJobAny,
  contracts.describeRetryJobAny.line
);
export const describeRetryPipelineAnyLive = implementDescription(
  contracts.describeRetryPipelineAny,
  contracts.describeRetryPipelineAny.line
);
export const describeRunPipelineLive = implementDescription(
  contracts.describeRunPipeline,
  contracts.describeRunPipeline.line
);
export const describeSetVariableLive = implementDescription(
  contracts.describeSetVariable,
  contracts.describeSetVariable.line
);
export const describeSignInLive = implementDescription(
  contracts.describeSignIn,
  contracts.describeSignIn.line
);
export const describeTwoFactorLive = implementDescription(
  contracts.describeTwoFactor,
  contracts.describeTwoFactor.line
);
