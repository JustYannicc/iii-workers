// Every function the worker serves, for the worker and its tests.
import { serve } from "iii-effect";

import {
  getAboutLive,
  getAppLive,
  getOperationLive,
  listAppsLive,
  listChangesLive,
  startChangesLive,
} from "./account.ts";
import {
  approveApprovalLive,
  cancelApprovalLive,
  commentApprovalLive,
  declineApprovalLive,
  getApprovalLive,
  listApprovalsLive,
  reassignApprovalLive,
  startApprovalLive,
} from "./approvals.ts";
import { copyAnyFileLive, replaceFileLive } from "./asked.ts";
import {
  downloadFileLive,
  downloadRevisionLive,
  restoreRevisionLive,
  uploadFileLive,
} from "./bytes.ts";
import {
  createCommentLive,
  createReplyLive,
  deleteCommentLive,
  deleteReplyLive,
  getCommentLive,
  getReplyLive,
  listCommentsLive,
  listRepliesLive,
  updateCommentLive,
  updateReplyLive,
} from "./comments.ts";
import {
  deleteFileLive,
  emptyTrashLive,
  previewEmptyTrashLive,
} from "./deletions.ts";
import { describing } from "./describing.ts";
import {
  createDriveLive,
  deleteDriveLive,
  getDriveLive,
  hideDriveLive,
  listDrivesLive,
  unhideDriveLive,
  updateAnyDriveLive,
  updateDriveLive,
} from "./drives.ts";
import {
  copyFileLive,
  createAnyFileLive,
  createFileLive,
  cseKeyServiceLive,
  generateIdsLive,
} from "./file-changes.ts";
import { updateAnyFileLive, updateFileLive } from "./file-updates.ts";
import {
  fileReadersLive,
  getFileLive,
  listFilesLive,
  readFileLive,
} from "./files.ts";
import { listLabelsLive, modifyLabelsLive } from "./labels.ts";
import {
  createPermissionLive,
  deletePermissionLive,
  getAccessProposalLive,
  getPermissionLive,
  listAccessProposalsLive,
  listPermissionsLive,
  resolveAccessProposalLive,
  updatePermissionLive,
} from "./permissions.ts";
import { plannedFunctions } from "./planned.ts";
import {
  deleteRevisionLive,
  getRevisionLive,
  listRevisionsLive,
  updateAnyRevisionLive,
  updateRevisionLive,
} from "./revisions.ts";
import { searchFilesLive } from "./search.ts";

export const handlers = [
  listFilesLive,
  searchFilesLive,
  getFileLive,
  fileReadersLive,
  readFileLive,
  getAboutLive,
  listAppsLive,
  getAppLive,
  startChangesLive,
  listChangesLive,
  getOperationLive,
  listApprovalsLive,
  getApprovalLive,
  startApprovalLive,
  approveApprovalLive,
  declineApprovalLive,
  cancelApprovalLive,
  commentApprovalLive,
  reassignApprovalLive,
  listCommentsLive,
  getCommentLive,
  createCommentLive,
  updateCommentLive,
  deleteCommentLive,
  listRepliesLive,
  getReplyLive,
  createReplyLive,
  updateReplyLive,
  deleteReplyLive,
  createFileLive,
  createAnyFileLive,
  updateFileLive,
  updateAnyFileLive,
  copyFileLive,
  deleteFileLive,
  previewEmptyTrashLive,
  emptyTrashLive,
  generateIdsLive,
  cseKeyServiceLive,
  listLabelsLive,
  modifyLabelsLive,
  listPermissionsLive,
  getPermissionLive,
  createPermissionLive,
  updatePermissionLive,
  deletePermissionLive,
  listAccessProposalsLive,
  getAccessProposalLive,
  resolveAccessProposalLive,
  listRevisionsLive,
  getRevisionLive,
  updateRevisionLive,
  updateAnyRevisionLive,
  deleteRevisionLive,
  listDrivesLive,
  getDriveLive,
  createDriveLive,
  updateDriveLive,
  updateAnyDriveLive,
  deleteDriveLive,
  hideDriveLive,
  unhideDriveLive,
  downloadFileLive,
  uploadFileLive,
  downloadRevisionLive,
  restoreRevisionLive,
  replaceFileLive,
  copyAnyFileLive,
  ...describing,
  ...plannedFunctions,
] as const;

export const functions = serve(...handlers);
