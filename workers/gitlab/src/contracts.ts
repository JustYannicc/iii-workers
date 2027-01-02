// What the worker offers: ids, typed input and output, typed failures, for callers to import as
// `gitlab/contracts`. Every function takes `account`, the name of a connected GitLab account;
// without it the default account is used. Function ids follow iii's github worker:
// gitlab::<thing>::<verb>, with mr where github has pr and pipeline where it has run.
export { api, apiGet, describeApi } from "./contracts/api.ts";
export { AskFailure, NotWhatWasApproved } from "./contracts/asking.ts";
export {
  cancelJob,
  cancelPipeline,
  describeCancelJob,
  describeCancelPipeline,
  describePlayJob,
  describeRetryJob,
  describeRetryPipeline,
  describeRunPipeline,
  playJob,
  retryJob,
  retryPipeline,
  runPipeline,
} from "./contracts/ci-changes.ts";
export {
  deleteComment,
  describeDeleteComment,
  describeEditCommentAny,
  editComment,
  editCommentAny,
} from "./contracts/comments.ts";
export {
  commitFiles,
  commitFilesAny,
  describeCommitFilesAny,
} from "./contracts/commit.ts";
export {
  closeIssue,
  closeIssueAny,
  commentIssue,
  commentIssueAny,
  createIssue,
  createIssueAny,
  describeCloseIssueAny,
  describeCommentIssueAny,
  describeCreateIssueAny,
  describeEditIssueAny,
  editIssue,
  editIssueAny,
} from "./contracts/issue-changes.ts";
export {
  addMember,
  changeMember,
  describeAddMember,
  describeChangeMember,
  describeRemoveMember,
  InProject,
  levelOf,
  listMembers,
  Member,
  removeMember,
  roleOf,
  viewMember,
  Visibility,
  type Role,
  type ThroughGroups,
} from "./contracts/members.ts";
export {
  approveRequest,
  createInvitation,
  deleteInvitation,
  denyRequest,
  describeApproveRequest,
  describeCreateInvitation,
  describeDeleteInvitation,
  describeDenyRequest,
} from "./contracts/letting-in.ts";
export {
  deleteProject,
  describeDeleteProject,
  describeRestoreProject,
  restoreProject,
} from "./contracts/deleting.ts";
export { changeAddress, describeChangeAddress } from "./contracts/moving.ts";
export {
  changeFeatures,
  describeChangeFeatures,
  type Feature,
} from "./contracts/features.ts";
export {
  changeMerging,
  describeChangeMerging,
  MergeSettings,
} from "./contracts/merging.ts";
export {
  archiveProject,
  archiveProjectAny,
  createInGroup,
  createProject,
  describeArchiveProjectAny,
  describeCreateInGroup,
  describeEditProjectAny,
  describeUnarchiveProject,
  editProject,
  editProjectAny,
  unarchiveProject,
} from "./contracts/projects.ts";
export {
  approveMr,
  approveMrAny,
  commentMr,
  commentMrAny,
  createMr,
  createMrAny,
  describeApproveMrAny,
  describeCommentMrAny,
  describeCreateMrAny,
  describeEditMrAny,
  describeMergeMrAny,
  describeReplyMrAny,
  editMr,
  editMrAny,
  mergeMr,
  mergeMrAny,
  replyMr,
  replyMrAny,
} from "./contracts/mr-changes.ts";
export {
  describeReviewMrAny,
  reviewMr,
  reviewMrAny,
} from "./contracts/mr-review.ts";
export {
  describeRebaseMrAny,
  describeStopAutoMergeAny,
  rebaseMr,
  rebaseMrAny,
  stopAutoMerge,
  stopAutoMergeAny,
} from "./contracts/mr-work.ts";
export { NotDone } from "./contracts/not-done.ts";
export {
  IssueChanged,
  MergeRequestChanged,
  PipelineFinished,
  issueChanged,
  mergeRequestChanged,
  onAccountRemoved,
  pipelineFinished,
} from "./contracts/events.ts";
export {
  type Allowed,
  type BranchRule,
  changeRule,
  describeChangeRule,
  describeProtectBranchAny,
  describeUnprotectBranch,
  type OwnRule,
  protectBranch,
  protectBranchAny,
  unprotectBranch,
  viewRules,
} from "./contracts/branch-rules.ts";
export {
  createBranch,
  createBranchAny,
  createUpload,
  deleteBranch,
  describeCreateBranchAny,
  describeCreateUpload,
  describeDeleteBranch,
} from "./contracts/repo-changes.ts";
export {
  deleteVariable,
  describeDeleteVariable,
  describeSetVariable,
  setVariable,
} from "./contracts/variable-changes.ts";
export {
  Job,
  Pipeline,
  PipelineSummary,
  jobArtifact,
  jobLog,
  listPipelines,
  viewJob,
  viewPipeline,
} from "./contracts/ci.ts";
export {
  downloadExport,
  downloadFile,
  HELD_REPORTS,
} from "./contracts/file-download.ts";
export {
  Archive,
  downloadArtifacts,
  downloadRepo,
  latestArtifacts,
} from "./contracts/files.ts";
export {
  NotPossible,
  PASSWORD,
  SIGN_IN,
  TWO_FACTOR,
  changePassword,
  describeChangePassword,
  describeSignIn,
  describeTwoFactor,
  signIn,
  twoFactor,
  type Impossible,
} from "./contracts/impossible.ts";
export {
  Event,
  Todo,
  Variable,
  doneTodo,
  listEvents,
  listTodos,
  listVariables,
} from "./contracts/inbox.ts";
export { Item, ItemsFailed, Problem, type Kind } from "item-pages/format";
export { changeItem, listClicks } from "./contracts/items-click.ts";
export {
  itemsChanged,
  ItemsChanged,
  lookForChanges,
} from "./contracts/items-change.ts";
export { itemChoices, itemFile, itemFiles } from "./contracts/items-files.ts";
export { readItem } from "./contracts/items-read.ts";
export { itemSources, listItems } from "./contracts/items.ts";
export {
  Issue,
  listIssueNotes,
  listIssues,
  viewIssue,
} from "./contracts/issues.ts";
export { LineNotPlaced } from "./contracts/line-not-placed.ts";
export {
  findLinkedItems,
  readLinkedItems,
  type FoundItem,
  type LinkedAnswer,
  type LinkedChecks,
  type LinkedItem,
} from "./contracts/linked.ts";
export {
  Discussion,
  MergeRequest,
  diffMr,
  listMrCommits,
  listMrDiscussions,
  listMrs,
  viewMr,
} from "./contracts/mrs.ts";
export {
  MASKED_VALUE,
  NotOffered,
  Refusal,
  TERMINAL_PLAN,
  TOKEN_PLAN,
  TOO_LARGE,
  createToken,
  describeCreateToken,
  describeJobTerminal,
  jobTerminal,
  type Plan,
} from "./contracts/planned.ts";
export { closeRelay, NotForThisCaller, openRelay } from "./contracts/relay.ts";
export {
  Branch,
  Project,
  TreeEntry,
  compareRefs,
  listBranches,
  listCommits,
  listRepos,
  listTree,
  readFile,
  viewCommit,
  viewRepo,
  viewUser,
} from "./contracts/repos.ts";
export {
  CodeHit,
  Release,
  listReleases,
  searchCode,
  searchCommits,
  searchIssues,
  searchMrs,
  searchRepos,
  viewRelease,
} from "./contracts/search.ts";
export {
  IssueState,
  MrState,
  PipelineState,
  WatchedIssue,
  WatchedMr,
  WatchedPipeline,
  issueEvent,
  issueWatchStatus,
  lookAtIssues,
  lookAtMrs,
  lookAtPipelines,
  mrEvent,
  mrWatchStatus,
  pipelineEvent,
  pipelineWatchStatus,
  unwatchIssue,
  unwatchMr,
  unwatchPipeline,
  watchIssue,
  watchMr,
  watchPipeline,
} from "./contracts/watch.ts";
export {
  Commit,
  Diff,
  Failure,
  FilePath,
  GroupId,
  Iid,
  Labels,
  Milestone,
  Note,
  NumericId,
  ProjectId,
  Ref,
  ServiceRefused,
  UnexpectedAnswer,
  User,
  account,
  maybe,
  optional,
  paging,
} from "./contracts/shapes.ts";
