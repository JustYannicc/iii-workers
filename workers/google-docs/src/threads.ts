/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Comment and suggestion threads as documents.get gives them with commentsViewMode
// COMMENTS_VIEW_MODE_INCLUDED, and as the functions answer them. Comments sit on the document;
// where each is anchored sits on the tab it is in.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#CommentThread
import { Schema } from "effect";

const Text = Schema.optionalKey(Schema.String);
const Flag = Schema.optionalKey(Schema.Boolean);

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Post
const GooglePost = Schema.Struct({
  assigneeEmail: Text,
  author: Schema.optionalKey(
    Schema.Struct({ anonymous: Flag, displayName: Text, me: Flag })
  ),
  commentAction: Text,
  content: Text,
  createTime: Text,
  deleted: Flag,
  postId: Text,
  suggestionAction: Text,
  updateTime: Text,
});
type GooglePost = typeof GooglePost.Type;

const GoogleRange = Schema.Struct({
  endIndex: Schema.optionalKey(Schema.Int),
  segmentId: Text,
  startIndex: Schema.optionalKey(Schema.Int),
  tabId: Text,
});

const GoogleComment = Schema.Struct({
  anchorId: Text,
  commentId: Schema.String,
  headPost: Schema.optionalKey(GooglePost),
  plainTextQuote: Text,
  replies: Schema.optionalKey(Schema.Array(GooglePost)),
  status: Text,
});
type GoogleComment = typeof GoogleComment.Type;

const GoogleSuggestion = Schema.Struct({
  headPost: Schema.optionalKey(GooglePost),
  replies: Schema.optionalKey(Schema.Array(GooglePost)),
  status: Text,
  suggestionId: Schema.String,
  summaryText: Text,
});

const Anchors = Schema.optionalKey(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      anchorId: Text,
      ranges: Schema.optionalKey(Schema.Array(GoogleRange)),
    })
  )
);

interface AnchoredTab {
  readonly documentTab?: { readonly commentAnchors?: typeof Anchors.Type };
  readonly childTabs?: readonly AnchoredTab[];
}
const AnchoredTabSchema: Schema.Codec<AnchoredTab, unknown> = Schema.Struct({
  childTabs: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => AnchoredTabSchema))
  ),
  documentTab: Schema.optionalKey(Schema.Struct({ commentAnchors: Anchors })),
});

export const Threads = Schema.Struct({
  comments: Schema.optionalKey(Schema.Array(GoogleComment)),
  suggestions: Schema.optionalKey(Schema.Array(GoogleSuggestion)),
  tabs: Schema.optionalKey(Schema.Array(AnchoredTabSchema)),
});
export type Threads = typeof Threads.Type;

const postOf = (post: GooglePost) => ({
  action:
    post.commentAction === "RESOLVE" ||
    post.commentAction === "REOPEN" ||
    post.suggestionAction === "ACCEPT" ||
    post.suggestionAction === "REJECT"
      ? (post.commentAction ?? post.suggestionAction ?? null)
      : null,
  assignee_email: post.assigneeEmail ?? null,
  author:
    post.author?.anonymous === true ? null : (post.author?.displayName ?? null),
  author_is_me: post.author?.me === true,
  content: post.content ?? "",
  created_at: post.createTime ?? null,
  deleted: post.deleted === true,
  post_id: post.postId ?? "",
  updated_at: post.updateTime ?? null,
});

type AnchorMap = NonNullable<typeof Anchors.Type>;

/** Every tab's comment anchors, nested tabs' included, by anchor id. */
export const anchorsOf = (tabs: readonly AnchoredTab[]): AnchorMap => {
  const found: Record<string, AnchorMap[string]> = {};
  for (const tab of tabs) {
    Object.assign(
      found,
      tab.documentTab?.commentAnchors ?? {},
      anchorsOf(tab.childTabs ?? [])
    );
  }
  return found;
};

export const commentOf = (comment: GoogleComment, anchors: AnchorMap) => {
  const anchor = anchors[comment.anchorId ?? ""];
  return {
    comment_id: comment.commentId,
    head: comment.headPost === undefined ? null : postOf(comment.headPost),
    quote: comment.plainTextQuote ?? null,
    ranges: (anchor?.ranges ?? []).map((range) => ({
      end_index: range.endIndex ?? 0,
      segment_id: range.segmentId ?? null,
      start_index: range.startIndex ?? 0,
      tab_id: range.tabId ?? null,
    })),
    replies: (comment.replies ?? []).map(postOf),
    replies_cut: false,
    status: comment.status ?? "OPEN",
  };
};

export const suggestionOf = (suggestion: typeof GoogleSuggestion.Type) => ({
  head: suggestion.headPost === undefined ? null : postOf(suggestion.headPost),
  replies: (suggestion.replies ?? []).map(postOf),
  replies_cut: false,
  status: suggestion.status ?? "OPEN",
  suggestion_id: suggestion.suggestionId,
  summary: suggestion.summaryText ?? "",
});
