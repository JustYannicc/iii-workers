// The functions written by hand that ask, by their ids without the worker's name.
import * as asked from "./contracts/asked.ts";
import * as marks from "./marks/by-hand.ts";

export const BY_HAND = {
  "attachments::upload": {
    asked: asked.uploadAttachmentAsked,
    mark: marks.uploadAttachmentMark,
  },
  "blogposts::create": {
    asked: asked.createBlogPostAsked,
    mark: marks.createBlogPostMark,
  },
  "blogposts::rename": {
    asked: asked.renameBlogPostAsked,
    mark: marks.renameBlogPostMark,
  },
  "blogposts::update": {
    asked: asked.updateBlogPostAsked,
    mark: marks.updateBlogPostMark,
  },
  "comments::create": {
    asked: asked.createCommentAsked,
    mark: marks.createCommentMark,
  },
  "inline-comments::create": {
    asked: asked.createInlineCommentAsked,
    mark: marks.createInlineCommentMark,
  },
  "inline-comments::resolve": {
    asked: asked.resolveInlineCommentAsked,
    mark: marks.resolveInlineCommentMark,
  },
  "pages::create": {
    asked: asked.createPageAsked,
    mark: marks.createPageMark,
  },
  "pages::delete": {
    asked: asked.deletePageAsked,
    mark: marks.deletePageMark,
  },
  "pages::update": {
    asked: asked.updatePageAsked,
    mark: marks.updatePageMark,
  },
} as const;
