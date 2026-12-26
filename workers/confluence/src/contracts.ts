// What the worker offers, as `confluence/contracts`: ids, typed input and output, typed failures,
// one module per kind of thing. Every function takes `account`, the name of a connected Atlassian
// account (the default without it), and `site`, the Confluence site (the account's only one
// without it). Functions that change nothing are marked readOnly; every other one creates, edits,
// deletes or comments in a person's name. The generated functions, one per operation of
// Confluence's REST APIs, are built from Atlassian's documents in src/api.ts.
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { SiteNotFound } from "atlassian";

export { downloadAttachment } from "./contracts/attachments.ts";
export {
  createBlogPost,
  createComment,
  createInlineComment,
  createPage,
  deletePage,
  describeCreateBlogPost,
  describeCreateComment,
  describeCreateInlineComment,
  describeCreatePage,
  describeDeletePage,
  describeRenameBlogPost,
  describeResolveInlineComment,
  describeUpdateBlogPost,
  describeUpdatePage,
  describeUploadAttachment,
  renameBlogPost,
  resolveInlineComment,
  updateBlogPost,
  updatePage,
  uploadAttachment,
} from "./contracts/asked.ts";
export {
  BlogPost,
  BlogPostSummary,
  getBlogPost,
  listBlogPosts,
} from "./contracts/blogposts.ts";
export {
  Comment,
  InlineComment,
  listComments,
  listInlineComments,
} from "./contracts/comments.ts";
export {
  getPage,
  listPages,
  listSites,
  listSpaces,
  Page,
  PageSummary,
  searchContent,
  Space,
} from "./contracts/pages.ts";
export {
  createDraft,
  MadeNotDraft,
  unwatchLabel,
  unwatchPage,
  unwatchSpace,
  watchLabel,
  watchPage,
  watchSpace,
} from "./contracts/own.ts";
export {
  BlogPostChanged,
  blogPostChanged,
  onAccountRemoved,
  PageChanged,
  pageChanged,
} from "./event-contracts.ts";
export {
  editWhiteboard,
  exportPage,
  exportSpace,
  getAdminKey,
  getUserEmails,
  listNotifications,
  listRecent,
  setAdminKey,
  setDatabaseEntry,
  setPersonalSettings,
  setPublicLink,
  setReaction,
  sharePage,
  spaceAnalytics,
  unarchivePage,
  updateFolder,
} from "./contracts/routes.ts";
export {
  IMPOSSIBLE,
  NotPossible,
  updateAccountSecurity,
} from "./contracts/impossible.ts";
// Each generated function's contract, by name (confluence::api::get-page-by-id is apiGetPageById),
// for callers and for the repository's checks. Written by scripts/contracts.ts.
// oxlint-disable-next-line no-barrel-file -- 370 generated names; listing them again here would only repeat the generated file
export * from "./contracts/generated.ts";
export {
  Failure,
  InputRefused,
  NotOffered,
  OfferedFailure,
  SpaceNotFound,
  WouldLoseFormatting,
} from "./contracts/shared.ts";
