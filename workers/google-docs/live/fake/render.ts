// The fake's document as documents.get answers it: structural elements with their indexes, tabs,
// headers, footers and footnotes, named ranges, and with commentsViewMode the comment and
// suggestion threads.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Document
import type { Doc, Post } from "./model.ts";
import { BREAK, CHIP, IMAGE, SECTION, TABLE } from "./model.ts";

const MARKS = new RegExp(`(?<mark>[${IMAGE}${BREAK}${CHIP}])`, "u");

/** One paragraph's elements: runs of text, and an element for each image, break and chip. */
const elementsOf = (
  doc: Doc,
  line: string,
  start: number,
  seen: { images: number; chips: number }
) => {
  const elements: unknown[] = [];
  let index = start;
  for (const piece of line.split(MARKS)) {
    const span = { endIndex: index + piece.length, startIndex: index };
    if (piece === IMAGE) {
      elements.push({
        ...span,
        inlineObjectElement: { inlineObjectId: doc.images[seen.images] },
      });
      seen.images += 1;
    } else if (piece === BREAK) {
      elements.push({ ...span, pageBreak: {} });
    } else if (piece === CHIP) {
      elements.push({ ...span, ...doc.chips[seen.chips] });
      seen.chips += 1;
    } else if (piece !== "") {
      elements.push({ ...span, textRun: { content: piece, textStyle: {} } });
    }
    index += piece.length;
  }
  return elements;
};

/** Text as structural elements, from index `first`. */
const contentOf = (doc: Doc, text: string, first: number) => {
  const content: unknown[] =
    first === 1 ? [{ endIndex: 1, sectionBreak: { sectionStyle: {} } }] : [];
  const seen = { chips: 0, images: 0, tables: 0 };
  let start = first;
  for (const line of text.match(/[^\n]*\n/gu) ?? []) {
    const span = { endIndex: start + line.length, startIndex: start };
    if (line === `${TABLE}\n`) {
      const size = doc.tables[seen.tables] ?? { columns: 1, rows: 1 };
      seen.tables += 1;
      content.push({
        ...span,
        table: {
          ...size,
          tableRows: Array.from({ length: size.rows }, () => ({
            tableCells: Array.from({ length: size.columns }, () => ({
              content: [],
            })),
          })),
        },
      });
    } else if (line === `${SECTION}\n`) {
      content.push({ ...span, sectionBreak: { sectionStyle: {} } });
    } else {
      content.push({
        ...span,
        paragraph: {
          elements: elementsOf(doc, line, start, seen),
          paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
        },
      });
    }
    start += line.length;
  }
  return content;
};

const segmentsOf = (doc: Doc, kind: "header" | "footer" | "footnote") =>
  Object.fromEntries(
    Object.entries(doc.segments)
      .filter(([, segment]) => segment.kind === kind)
      .map(([id, segment]) => [
        id,
        { [`${kind}Id`]: id, content: contentOf(doc, segment.text, 0) },
      ])
  );

const namedRangesOf = (doc: Doc) =>
  Object.fromEntries(
    [...new Set(doc.ranges.map((range) => range.name))].map((name) => [
      name,
      {
        name,
        namedRanges: doc.ranges
          .filter((range) => range.name === name)
          .map((range) => ({
            name,
            namedRangeId: range.id,
            ranges: [
              { endIndex: range.end, startIndex: range.start, tabId: "t.0" },
            ],
          })),
      },
    ])
  );

const postOf = (post: Post) => ({
  author: { displayName: "You", me: true },
  content: post.content,
  createTime: "2026-12-08T09:00:00Z",
  postId: post.postId,
  ...(post.commentAction === undefined
    ? {}
    : { commentAction: post.commentAction }),
  ...(post.assigneeEmail === undefined
    ? {}
    : { assigneeEmail: post.assigneeEmail }),
});

const threadsOf = (doc: Doc) => ({
  comments: doc.comments.map((comment) => ({
    anchorId: `anchor.${comment.commentId}`,
    commentId: comment.commentId,
    ...(comment.posts[0] === undefined
      ? {}
      : { headPost: postOf(comment.posts[0]) }),
    plainTextQuote: comment.quote,
    replies: comment.posts.slice(1).map(postOf),
    status: comment.status,
  })),
  suggestions: doc.suggestions.map((suggestion) => ({
    replies: suggestion.posts.map(postOf),
    status: suggestion.status,
    suggestionId: suggestion.suggestionId,
    summaryText: suggestion.summary,
  })),
});

const anchorsOf = (doc: Doc) =>
  Object.fromEntries(
    doc.comments.map((comment) => [
      `anchor.${comment.commentId}`,
      {
        anchorId: `anchor.${comment.commentId}`,
        ranges: [
          { endIndex: comment.end, startIndex: comment.start, tabId: "t.0" },
        ],
      },
    ])
  );

/** The tabs, nested under their parents; only the first holds the body. */
const tabsOf = (doc: Doc, first: Record<string, unknown>) => {
  const make = (parent: string | undefined, level: number): unknown[] =>
    doc.tabs
      .filter((tab) => tab.parentTabId === parent)
      .map((tab) => ({
        childTabs: make(tab.tabId, level + 1),
        documentTab:
          tab.tabId === "t.0"
            ? first
            : { body: { content: contentOf(doc, "\n", 1) } },
        tabProperties: { ...tab, nestingLevel: level },
      }));
  return make(undefined, 0);
};

export const documentOf = (
  id: string,
  doc: Doc,
  options: { readonly tabs: boolean; readonly comments: boolean }
) => {
  const documentTab = {
    body: { content: contentOf(doc, doc.text, 1) },
    documentStyle: doc.documentStyle,
    footers: segmentsOf(doc, "footer"),
    footnotes: segmentsOf(doc, "footnote"),
    headers: segmentsOf(doc, "header"),
    namedRanges: namedRangesOf(doc),
    ...(options.comments ? { commentAnchors: anchorsOf(doc) } : {}),
  };
  return {
    documentId: id,
    revisionId: `rev-${doc.revision}`,
    title: doc.title,
    ...(options.tabs ? { tabs: tabsOf(doc, documentTab) } : documentTab),
    ...(options.comments ? threadsOf(doc) : {}),
  };
};
