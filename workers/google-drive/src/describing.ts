// The lines approval-gate shows beside a held call, one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import {
  describeApproveApproval,
  describeBlockUser,
  describeCancelApproval,
  describeCommentApproval,
  describeCopyAny,
  describeCreateAnyFile,
  describeCreateComment,
  describeCreatePermission,
  describeCreateReply,
  describeDeclineApproval,
  describeDeleteComment,
  describeDeleteDrive,
  describeDeleteFile,
  describeDeletePermission,
  describeDeleteReply,
  describeDeleteRevision,
  describeEmptyTrash,
  describeInstallApp,
  describeModifyLabels,
  describeReassignApproval,
  describeReplace,
  describeReportFile,
  describeRequestAccess,
  describeRequestSignature,
  describeResolveAccessProposal,
  describeRestoreRevision,
  describeStartApproval,
  describeUpdateAnyDrive,
  describeUpdateAnyFile,
  describeUpdateAnyRevision,
  describeUpdateComment,
  describeUpdatePermission,
  describeUpdateReply,
} from "./contracts.ts";

export const describeApproveApprovalLive = implementDescription(
  describeApproveApproval,
  describeApproveApproval.line
);
export const describeBlockUserLive = implementDescription(
  describeBlockUser,
  describeBlockUser.line
);
export const describeCancelApprovalLive = implementDescription(
  describeCancelApproval,
  describeCancelApproval.line
);
export const describeCommentApprovalLive = implementDescription(
  describeCommentApproval,
  describeCommentApproval.line
);
export const describeCopyAnyLive = implementDescription(
  describeCopyAny,
  describeCopyAny.line
);
export const describeCreateAnyFileLive = implementDescription(
  describeCreateAnyFile,
  describeCreateAnyFile.line
);
export const describeCreateCommentLive = implementDescription(
  describeCreateComment,
  describeCreateComment.line
);
export const describeCreatePermissionLive = implementDescription(
  describeCreatePermission,
  describeCreatePermission.line
);
export const describeCreateReplyLive = implementDescription(
  describeCreateReply,
  describeCreateReply.line
);
export const describeDeclineApprovalLive = implementDescription(
  describeDeclineApproval,
  describeDeclineApproval.line
);
export const describeDeleteCommentLive = implementDescription(
  describeDeleteComment,
  describeDeleteComment.line
);
export const describeDeleteDriveLive = implementDescription(
  describeDeleteDrive,
  describeDeleteDrive.line
);
export const describeDeleteFileLive = implementDescription(
  describeDeleteFile,
  describeDeleteFile.line
);
export const describeDeletePermissionLive = implementDescription(
  describeDeletePermission,
  describeDeletePermission.line
);
export const describeDeleteReplyLive = implementDescription(
  describeDeleteReply,
  describeDeleteReply.line
);
export const describeDeleteRevisionLive = implementDescription(
  describeDeleteRevision,
  describeDeleteRevision.line
);
export const describeEmptyTrashLive = implementDescription(
  describeEmptyTrash,
  describeEmptyTrash.line
);
export const describeInstallAppLive = implementDescription(
  describeInstallApp,
  describeInstallApp.line
);
export const describeModifyLabelsLive = implementDescription(
  describeModifyLabels,
  describeModifyLabels.line
);
export const describeReassignApprovalLive = implementDescription(
  describeReassignApproval,
  describeReassignApproval.line
);
export const describeReplaceLive = implementDescription(
  describeReplace,
  describeReplace.line
);
export const describeReportFileLive = implementDescription(
  describeReportFile,
  describeReportFile.line
);
export const describeRequestAccessLive = implementDescription(
  describeRequestAccess,
  describeRequestAccess.line
);
export const describeRequestSignatureLive = implementDescription(
  describeRequestSignature,
  describeRequestSignature.line
);
export const describeResolveAccessProposalLive = implementDescription(
  describeResolveAccessProposal,
  describeResolveAccessProposal.line
);
export const describeRestoreRevisionLive = implementDescription(
  describeRestoreRevision,
  describeRestoreRevision.line
);
export const describeStartApprovalLive = implementDescription(
  describeStartApproval,
  describeStartApproval.line
);
export const describeUpdateAnyDriveLive = implementDescription(
  describeUpdateAnyDrive,
  describeUpdateAnyDrive.line
);
export const describeUpdateAnyFileLive = implementDescription(
  describeUpdateAnyFile,
  describeUpdateAnyFile.line
);
export const describeUpdateAnyRevisionLive = implementDescription(
  describeUpdateAnyRevision,
  describeUpdateAnyRevision.line
);
export const describeUpdateCommentLive = implementDescription(
  describeUpdateComment,
  describeUpdateComment.line
);
export const describeUpdatePermissionLive = implementDescription(
  describeUpdatePermission,
  describeUpdatePermission.line
);
export const describeUpdateReplyLive = implementDescription(
  describeUpdateReply,
  describeUpdateReply.line
);

export const describing = [
  describeApproveApprovalLive,
  describeBlockUserLive,
  describeCancelApprovalLive,
  describeCommentApprovalLive,
  describeCopyAnyLive,
  describeCreateAnyFileLive,
  describeCreateCommentLive,
  describeCreatePermissionLive,
  describeCreateReplyLive,
  describeDeclineApprovalLive,
  describeDeleteCommentLive,
  describeDeleteDriveLive,
  describeDeleteFileLive,
  describeDeletePermissionLive,
  describeDeleteReplyLive,
  describeDeleteRevisionLive,
  describeEmptyTrashLive,
  describeInstallAppLive,
  describeModifyLabelsLive,
  describeReassignApprovalLive,
  describeReplaceLive,
  describeReportFileLive,
  describeRequestAccessLive,
  describeRequestSignatureLive,
  describeResolveAccessProposalLive,
  describeRestoreRevisionLive,
  describeStartApprovalLive,
  describeUpdateAnyDriveLive,
  describeUpdateAnyFileLive,
  describeUpdateAnyRevisionLive,
  describeUpdateCommentLive,
  describeUpdatePermissionLive,
  describeUpdateReplyLive,
] as const;
