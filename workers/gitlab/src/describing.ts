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
export const describeDeleteCommentLive = implementDescription(
  contracts.describeDeleteComment,
  contracts.describeDeleteComment.line
);
export const describeDeleteVariableLive = implementDescription(
  contracts.describeDeleteVariable,
  contracts.describeDeleteVariable.line
);
export const describeEditCommentAnyLive = implementDescription(
  contracts.describeEditCommentAny,
  contracts.describeEditCommentAny.line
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
export const describeMergeMrAnyLive = implementDescription(
  contracts.describeMergeMrAny,
  contracts.describeMergeMrAny.line
);
export const describePlayJobLive = implementDescription(
  contracts.describePlayJob,
  contracts.describePlayJob.line
);
export const describeRebaseMrAnyLive = implementDescription(
  contracts.describeRebaseMrAny,
  contracts.describeRebaseMrAny.line
);
export const describeReplyMrAnyLive = implementDescription(
  contracts.describeReplyMrAny,
  contracts.describeReplyMrAny.line
);
export const describeRetryJobLive = implementDescription(
  contracts.describeRetryJob,
  contracts.describeRetryJob.line
);
export const describeRetryPipelineLive = implementDescription(
  contracts.describeRetryPipeline,
  contracts.describeRetryPipeline.line
);
export const describeReviewMrAnyLive = implementDescription(
  contracts.describeReviewMrAny,
  contracts.describeReviewMrAny.line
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
export const describeStopAutoMergeAnyLive = implementDescription(
  contracts.describeStopAutoMergeAny,
  contracts.describeStopAutoMergeAny.line
);
export const describeTwoFactorLive = implementDescription(
  contracts.describeTwoFactor,
  contracts.describeTwoFactor.line
);
export const describeAddMemberLive = implementDescription(
  contracts.describeAddMember,
  contracts.describeAddMember.line
);
export const describeChangeMemberLive = implementDescription(
  contracts.describeChangeMember,
  contracts.describeChangeMember.line
);
export const describeRemoveMemberLive = implementDescription(
  contracts.describeRemoveMember,
  contracts.describeRemoveMember.line
);
export const describeApproveRequestLive = implementDescription(
  contracts.describeApproveRequest,
  contracts.describeApproveRequest.line
);
export const describeCreateInvitationLive = implementDescription(
  contracts.describeCreateInvitation,
  contracts.describeCreateInvitation.line
);
export const describeDeleteInvitationLive = implementDescription(
  contracts.describeDeleteInvitation,
  contracts.describeDeleteInvitation.line
);
export const describeDenyRequestLive = implementDescription(
  contracts.describeDenyRequest,
  contracts.describeDenyRequest.line
);
export const describeChangeRuleLive = implementDescription(
  contracts.describeChangeRule,
  contracts.describeChangeRule.line
);
export const describeProtectBranchAnyLive = implementDescription(
  contracts.describeProtectBranchAny,
  contracts.describeProtectBranchAny.line
);
export const describeUnprotectBranchLive = implementDescription(
  contracts.describeUnprotectBranch,
  contracts.describeUnprotectBranch.line
);
export const describeArchiveProjectAnyLive = implementDescription(
  contracts.describeArchiveProjectAny,
  contracts.describeArchiveProjectAny.line
);
export const describeCreateInGroupLive = implementDescription(
  contracts.describeCreateInGroup,
  contracts.describeCreateInGroup.line
);
export const describeChangeAddressLive = implementDescription(
  contracts.describeChangeAddress,
  contracts.describeChangeAddress.line
);
export const describeChangeFeaturesLive = implementDescription(
  contracts.describeChangeFeatures,
  contracts.describeChangeFeatures.line
);
export const describeChangeMergingLive = implementDescription(
  contracts.describeChangeMerging,
  contracts.describeChangeMerging.line
);
export const describeDeleteProjectLive = implementDescription(
  contracts.describeDeleteProject,
  contracts.describeDeleteProject.line
);
export const describeRestoreProjectLive = implementDescription(
  contracts.describeRestoreProject,
  contracts.describeRestoreProject.line
);
export const describeEditProjectAnyLive = implementDescription(
  contracts.describeEditProjectAny,
  contracts.describeEditProjectAny.line
);
export const describeUnarchiveProjectLive = implementDescription(
  contracts.describeUnarchiveProject,
  contracts.describeUnarchiveProject.line
);
