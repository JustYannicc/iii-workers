// The lines approval-gate shows beside a held call: one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import * as contracts from "./contracts.ts";

export const describeApiLive = implementDescription(
  contracts.describeApi,
  contracts.describeApi.line
);
export const describeApproveMrLive = implementDescription(
  contracts.describeApproveMr,
  contracts.describeApproveMr.line
);
export const describeCancelJobLive = implementDescription(
  contracts.describeCancelJob,
  contracts.describeCancelJob.line
);
export const describeCancelPipelineLive = implementDescription(
  contracts.describeCancelPipeline,
  contracts.describeCancelPipeline.line
);
export const describeChangePasswordLive = implementDescription(
  contracts.describeChangePassword,
  contracts.describeChangePassword.line
);
export const describeCloseIssueLive = implementDescription(
  contracts.describeCloseIssue,
  contracts.describeCloseIssue.line
);
export const describeCommentIssueLive = implementDescription(
  contracts.describeCommentIssue,
  contracts.describeCommentIssue.line
);
export const describeCommentMrLive = implementDescription(
  contracts.describeCommentMr,
  contracts.describeCommentMr.line
);
export const describeCommitFilesLive = implementDescription(
  contracts.describeCommitFiles,
  contracts.describeCommitFiles.line
);
export const describeCreateBranchLive = implementDescription(
  contracts.describeCreateBranch,
  contracts.describeCreateBranch.line
);
export const describeCreateIssueLive = implementDescription(
  contracts.describeCreateIssue,
  contracts.describeCreateIssue.line
);
export const describeCreateMrLive = implementDescription(
  contracts.describeCreateMr,
  contracts.describeCreateMr.line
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
export const describeEditIssueLive = implementDescription(
  contracts.describeEditIssue,
  contracts.describeEditIssue.line
);
export const describeEditMrLive = implementDescription(
  contracts.describeEditMr,
  contracts.describeEditMr.line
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
export const describeReplyMrLive = implementDescription(
  contracts.describeReplyMr,
  contracts.describeReplyMr.line
);
export const describeRetryJobLive = implementDescription(
  contracts.describeRetryJob,
  contracts.describeRetryJob.line
);
export const describeRetryPipelineLive = implementDescription(
  contracts.describeRetryPipeline,
  contracts.describeRetryPipeline.line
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
export const describeWatchProjectLive = implementDescription(
  contracts.describeWatchProject,
  contracts.describeWatchProject.line
);
