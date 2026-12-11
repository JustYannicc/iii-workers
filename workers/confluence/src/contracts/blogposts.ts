/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Blog posts: a space's dated news, read as text and written from text or storage format, as
// pages are. Their comments, labels, versions and the rest are the generated functions'.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  bodyInput,
  bodyOutput,
  ContentId,
  cursor,
  Failure,
  limit,
  message,
  NextCursor,
  site,
  SpaceRef,
  Title,
  Url,
  version,
} from "./shared.ts";

const BlogPostId = ContentId.annotate({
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
  description:
    "Reads one Confluence blog post: its title, space, version, and its body as text and in storage format.",
  error: Failure,
  id: "confluence::blogposts::get",
  input: Schema.Struct({ account, id: BlogPostId, site }),
  output: BlogPost,
  readOnly: true,
});

export const createBlogPost = defineFunction({
  description:
    "Publishes a blog post in a Confluence space from text or storage format, in the person's name; colleagues watching the space are told.",
  error: Failure,
  id: "confluence::blogposts::create",
  input: Schema.Struct({
    account,
    ...bodyInput,
    site,
    space: SpaceRef,
    title: Title,
  }),
  output: BlogPostSummary,
});

export const updateBlogPost = defineFunction({
  description:
    "Replaces a Confluence blog post's title or body as a new version. Without version, the current one is read first; with it, a post changed since fails with 409.",
  error: Failure,
  id: "confluence::blogposts::update",
  input: Schema.Struct({
    account,
    ...bodyInput,
    id: BlogPostId,
    message,
    site,
    title: Schema.optionalKey(Title),
    version,
  }),
  output: BlogPostSummary,
});
