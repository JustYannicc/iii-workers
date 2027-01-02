/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Blog posts: a space's dated news, read as text and written from text or storage format, as
// pages are. Their comments, labels, versions and the rest are the generated functions'.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  body,
  bodyOutput,
  ContentId,
  cursor,
  Failure,
  limit,
  NextCursor,
  site,
  SpaceRef,
  Url,
} from "./shared.ts";

export const BlogPostId = ContentId.annotate({
  description: "The blog post's id, the number in its address.",
});

/** A blog post as a list shows it. */
export const BlogPostSummary = Schema.Struct({
  id: Schema.String,
  space_id: Schema.String,
  status: Schema.String,
  title: Schema.String,
  url: Url,
  version: Schema.NullOr(Schema.Int),
});
export type BlogPostSummary = typeof BlogPostSummary.Type;

/** A blog post read on its own: the summary, who changed it last, when, and what it says. */
export const BlogPost = Schema.Struct({
  ...BlogPostSummary.fields,
  author_id: Schema.NullOr(Schema.String),
  ...bodyOutput,
  updated: Schema.NullOr(Schema.String),
});
export type BlogPost = typeof BlogPost.Type;

export const listBlogPosts = defineFunction({
  title: "List blog posts",
  description:
    "Lists a Confluence space's current blog posts, newest first, or the one with an exact title.",
  error: Failure,
  id: "confluence::blogposts::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    site,
    space: SpaceRef,
    title: Schema.optionalKey(
      Schema.String.annotate({ description: "Only the post with this title." })
    ),
  }),
  output: Schema.Struct({
    blogposts: Schema.Array(BlogPostSummary),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const getBlogPost = defineFunction({
  title: "Read a blog post",
  description:
    "Reads one Confluence blog post: its title, space, status, version, and its body as text and in storage format, or one of the two. Without a published one, it answers the draft (status draft), else the one archived or in the trash.",
  error: Failure,
  id: "confluence::blogposts::get",
  input: Schema.Struct({ account, body, id: BlogPostId, site }),
  output: BlogPost,
  readOnly: true,
});
