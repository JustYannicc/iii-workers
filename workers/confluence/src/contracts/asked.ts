// The functions written by hand that change something others read. Each asks the person first: its
// line and what it takes are in marks/by-hand.ts, its handler beside the reads.
import { askedByHand, namesField, openInput } from "atlassian";
import { Schema } from "effect";

import {
  createBlogPostMark,
  createCommentMark,
  createInlineCommentMark,
  createPageMark,
  deletePageMark,
  resolveInlineCommentMark,
  renameBlogPostMark,
  updateBlogPostMark,
  updatePageMark,
  uploadAttachmentMark,
} from "../marks/by-hand.ts";
import { BlogPostId, BlogPostSummary } from "./blogposts.ts";
import { Comment, CommentText, InlineComment } from "./comments.ts";
import { PageSummary } from "./pages.ts";
import {
  account,
  bodyInput,
  ContentId,
  Failure,
  message,
  site,
  SpaceRef,
  Title,
  Url,
  version,
  WouldLoseFormatting,
} from "./shared.ts";

/** What an edit replaced; the text itself stays in the history, at that version. */
const before = Schema.Struct({
  title: Schema.String,
  version: Schema.NullOr(Schema.Int),
}).annotate({
  description:
    "The title and the version it had, whose text its history keeps: confluence::api-v1::restore-content-version puts it back.",
});

export const createPageAsked = askedByHand(
  {
    title: "Create a page",
    description:
      "Creates a Confluence page in a space, under a parent page or at the top of the space's page tree, from text or storage format.",
    error: Failure,
    id: "confluence::pages::create",
    input: openInput({
      names: namesField(createPageMark),
      account,
      ...bodyInput,
      parent_id: Schema.optionalKey(ContentId),
      site,
      space: SpaceRef,
      title: Title,
    }),
    output: PageSummary,
  },
  createPageMark
);
export const createPage = createPageAsked.contract;
export const describeCreatePage = createPageAsked.line;

export const updatePageAsked = askedByHand(
  {
    title: "Change a page",
    description:
      "Replaces a Confluence page's title or body, as a new version. What the call leaves out stays. A new body needs version, and fails with 409 when the page changed since. Plain text does not replace a body that has more than paragraphs: the call is refused and nothing changes, naming what would go, also when that came to it after the person approved, then as WouldLoseFormatting; send storage. Changes only a page that is published: a draft or one in the trash is refused, naming what changes it.",
    error: Schema.Union([Failure, WouldLoseFormatting]),
    id: "confluence::pages::update",
    input: openInput({
      names: namesField(updatePageMark),
      account,
      ...bodyInput,
      id: ContentId,
      message: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(500)).annotate({
          description: "What changed, shown in the page's history.",
        })
      ),
      site,
      title: Schema.optionalKey(Title),
      version: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description:
            "The version the change was made against, needed with a new body, from confluence::pages::get.",
        })
      ),
    }),
    output: Schema.Struct({ ...PageSummary.fields, before }),
  },
  updatePageMark
);
export const updatePage = updatePageAsked.contract;
export const describeUpdatePage = updatePageAsked.line;

export const deletePageAsked = askedByHand(
  {
    title: "Delete a page",
    description:
      "Moves a Confluence page to the space's trash, where a space admin can restore it.",
    error: Failure,
    id: "confluence::pages::delete",
    input: openInput({
      names: namesField(deletePageMark),
      account,
      id: ContentId,
      site,
    }),
    output: Schema.Struct({ id: Schema.String }),
  },
  deletePageMark
);
export const deletePage = deletePageAsked.contract;
export const describeDeletePage = deletePageAsked.line;

export const createBlogPostAsked = askedByHand(
  {
    title: "Write a blog post",
    description:
      "Publishes a blog post in a Confluence space from text or storage format, in the person's name; colleagues watching the space are told.",
    error: Failure,
    id: "confluence::blogposts::create",
    input: openInput({
      names: namesField(createBlogPostMark),
      account,
      ...bodyInput,
      site,
      space: SpaceRef,
      title: Title,
    }),
    output: BlogPostSummary,
  },
  createBlogPostMark
);
export const createBlogPost = createBlogPostAsked.contract;
export const describeCreateBlogPost = createBlogPostAsked.line;

export const renameBlogPostAsked = askedByHand(
  {
    title: "Rename a blog post",
    description:
      "Gives a published Confluence blog post another title, as a new version, and keeps its text. A draft or one in the trash is refused, naming what changes it.",
    error: Failure,
    id: "confluence::blogposts::rename",
    input: openInput({
      names: namesField(renameBlogPostMark),
      account,
      id: BlogPostId,
      message,
      site,
      title: Title,
    }),
    output: Schema.Struct({ ...BlogPostSummary.fields, before }),
  },
  renameBlogPostMark
);
export const renameBlogPost = renameBlogPostAsked.contract;
export const describeRenameBlogPost = renameBlogPostAsked.line;

export const updateBlogPostAsked = askedByHand(
  {
    title: "Change a blog post",
    description:
      "Replaces a Confluence blog post's title or body as a new version. What the call leaves out stays. A new body needs version, and fails with 409 when the post changed since. Plain text does not replace a body that has more than paragraphs: the call is refused and nothing changes, naming what would go, also when that came to it after the person approved, then as WouldLoseFormatting; send storage. Changes only a post that is published: a draft or one in the trash is refused, naming what changes it.",
    error: Schema.Union([Failure, WouldLoseFormatting]),
    id: "confluence::blogposts::update",
    input: openInput({
      names: namesField(updateBlogPostMark),
      account,
      ...bodyInput,
      id: BlogPostId,
      message,
      site,
      title: Schema.optionalKey(Title),
      version,
    }),
    output: Schema.Struct({ ...BlogPostSummary.fields, before }),
  },
  updateBlogPostMark
);
export const updateBlogPost = updateBlogPostAsked.contract;
export const describeUpdateBlogPost = updateBlogPostAsked.line;

export const createCommentAsked = askedByHand(
  {
    title: "Comment on a page",
    description:
      "Adds a footer comment to a Confluence page, in the person's name.",
    error: Failure,
    id: "confluence::comments::create",
    input: openInput({
      names: namesField(createCommentMark),
      account,
      id: ContentId.annotate({ description: "The page's id." }),
      site,
      text: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(32_000)
      ).annotate({ description: "Plain text; blank lines part paragraphs." }),
    }),
    output: Comment,
  },
  createCommentMark
);
export const createComment = createCommentAsked.contract;
export const describeCreateComment = createCommentAsked.line;

export const createInlineCommentAsked = askedByHand(
  {
    title: "Comment on a passage",
    description:
      "Adds an inline comment to a passage of a Confluence page, in the person's name. Name the passage by its words; when they occur more than once, say which occurrence.",
    error: Failure,
    id: "confluence::inline-comments::create",
    input: openInput({
      names: namesField(createInlineCommentMark),
      account,
      id: ContentId.annotate({ description: "The page's id." }),
      occurrence: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description:
            "Which occurrence of selection to comment on, counting from 1; the first without it.",
        })
      ),
      selection: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(2000)
      ).annotate({
        description: "The words on the page to comment on, as the page reads.",
      }),
      site,
      text: CommentText,
    }),
    output: InlineComment,
  },
  createInlineCommentMark
);
export const createInlineComment = createInlineCommentAsked.contract;
export const describeCreateInlineComment = createInlineCommentAsked.line;

export const resolveInlineCommentAsked = askedByHand(
  {
    title: "Resolve a comment on a passage",
    description:
      "Resolves an inline comment on a Confluence page, or reopens it, keeping what it says.",
    error: Failure,
    id: "confluence::inline-comments::resolve",
    input: openInput({
      names: namesField(resolveInlineCommentMark),
      account,
      comment_id: ContentId.annotate({ description: "The comment's id." }),
      resolved: Schema.Boolean.annotate({
        description: "true resolves it; false reopens it.",
      }),
      site,
    }),
    output: InlineComment,
  },
  resolveInlineCommentMark
);
export const resolveInlineComment = resolveInlineCommentAsked.contract;
export const describeResolveInlineComment = resolveInlineCommentAsked.line;

export const uploadAttachmentAsked = askedByHand(
  {
    title: "Attach a file",
    description:
      "Attaches a file to a Confluence page or blog post, in the person's name; a file of the same name becomes its next version. Watchers are told unless minor_edit is true, the default.",
    error: Failure,
    id: "confluence::attachments::upload",
    input: openInput({
      names: namesField(uploadAttachmentMark),
      account,
      comment: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(255)).annotate({
          description: "What the file is, shown beside it.",
        })
      ),
      file: Schema.Struct({
        base64: Schema.String.annotate({ description: "The file's bytes." }),
        content_type: Schema.String.check(Schema.isMaxLength(255)),
        name: Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(255)
        ),
      }),
      id: ContentId.annotate({ description: "The page's or blog post's id." }),
      minor_edit: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "true (the default) tells no watcher; false notifies them as an edit does.",
        })
      ),
      site,
    }),
    output: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      url: Url,
      version: Schema.NullOr(Schema.Int),
    }),
  },
  uploadAttachmentMark
);
export const uploadAttachment = uploadAttachmentAsked.contract;
export const describeUploadAttachment = uploadAttachmentAsked.line;
