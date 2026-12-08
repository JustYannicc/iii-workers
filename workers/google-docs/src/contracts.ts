/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// The whole documents: read, create, and raw batch updates. Edits of one kind are in edits.ts.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  documentId,
  editedFields,
  Failure,
  fromIndex,
  Index,
  requiredRevisionId,
  SuggestionsViewMode,
  Tab,
  tabId,
  TabNotFound,
} from "./fields.ts";

export { Edited, Failure, Tab, TabNotFound } from "./fields.ts";
export {
  appendText,
  BulletPreset,
  createBullets,
  createNamedRange,
  deleteContent,
  deleteNamedRange,
  insertImage,
  insertPageBreak,
  insertTable,
  insertText,
  replaceAllText,
  replaceNamedRange,
  updateParagraphStyle,
  updateTextStyle,
} from "./edits.ts";
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

const NextIndex = Schema.NullOr(Index).annotate({
  description:
    "Pass as from_index to read on; null when the answer reached the end of the body.",
});

const read = {
  document_id: Schema.String,
  end_index: Schema.Int.annotate({
    description:
      "Where the body ends. Text inserted at end_index - 1 goes before the body's last line break.",
  }),
  next_index: NextIndex,
  revision_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The revision read; pass as required_revision_id to edit only if nobody changed the document since. Null without edit access.",
  }),
  tab_id: Schema.String.annotate({
    description:
      "The tab read. Every document has at least one; the first when tab_id was left out.",
  }),
  tabs: Schema.Array(Tab).annotate({
    description:
      "Every tab of the document, in order, nested ones after their parent.",
  }),
  title: Schema.String,
};

export const Paragraph = Schema.Struct({
  end_index: Index,
  start_index: Index,
  style: Schema.NullOr(Schema.String).annotate({
    description:
      "The paragraph's named style, such as NORMAL_TEXT or HEADING_1.",
  }),
  text: Schema.String.annotate({
    description:
      "The paragraph's text, ending in its line break unless the answer's limit cut it there (the rest comes from next_index). Character n is at start_index + n; what is not text (an image, a page break) is U+FFFC.",
  }),
});
export type Paragraph = typeof Paragraph.Type;

export const NamedRange = Schema.Struct({
  name: Schema.String,
  named_range_id: Schema.String,
  ranges: Schema.Array(
    Schema.Struct({ end_index: Schema.Int, start_index: Schema.Int })
  ),
});

export const getDocument = defineFunction({
  ...reads,
  description:
    "Reads a Google Doc as Google's own JSON: the body's structural elements with every index, the document style, its named ranges and its tabs. A long document comes in parts: pass next_index back as from_index. For the words alone use google-docs::documents::text.",
  error: Schema.Union([Failure, TabNotFound]),
  id: "google-docs::documents::get",
  input: Schema.Struct({
    account,
    document_id: documentId,
    from_index: fromIndex,
    suggestions_view_mode: Schema.optionalKey(
      SuggestionsViewMode.annotate({
        description:
          "How suggested changes are shown: inline, as if accepted, or as if rejected. DEFAULT_FOR_CURRENT_ACCESS when left out.",
      })
    ),
    tab_id: tabId,
  }),
  output: Schema.Struct({
    ...read,
    content: Schema.Array(Schema.Unknown).annotate({
      description:
        "The body's structural elements (paragraphs, tables, section breaks) from from_index on, as Google gives them. One too large to carry is replaced by { startIndex, endIndex, omitted }.",
    }),
    document_style: Schema.Unknown.annotate({
      description: "The tab's document style; null after the first part.",
    }),
    footer_ids: Schema.Array(Schema.String),
    footnote_ids: Schema.Array(Schema.String),
    header_ids: Schema.Array(Schema.String),
    lists_cut: Schema.Boolean.annotate({
      description:
        "named_ranges or footnote_ids were longer than a quarter of an answer and were cut; raising the getMaxChars setting shows more.",
    }),
    named_ranges: Schema.Array(NamedRange).annotate({
      description:
        "The tab's named ranges. These, the style and the header, footer and footnote ids come with the first part only, when from_index is left out.",
    }),
  }),
});

export const getText = defineFunction({
  ...reads,
  description:
    "Reads the text of a Google Doc paragraph by paragraph, each with its start and end index, so an edit can name a range. Paragraphs inside tables are included. A long document comes in parts: pass next_index back as from_index.",
  error: Schema.Union([Failure, TabNotFound]),
  id: "google-docs::documents::text",
  input: Schema.Struct({
    account,
    document_id: documentId,
    from_index: fromIndex,
    tab_id: tabId,
  }),
  output: Schema.Struct({ ...read, paragraphs: Schema.Array(Paragraph) }),
});

export const createDocument = defineFunction({
  ...writes,
  description:
    "Creates a blank Google Doc with a title, in the account's Drive. Fill it with google-docs::text::insert or google-docs::text::append.",
  error: Failure,
  id: "google-docs::documents::create",
  input: Schema.Struct({ account, title: Schema.String }),
  output: Schema.Struct({
    ...editedFields,
    title: Schema.String,
    web_link: Schema.String.annotate({
      description: "Where a person opens it in the browser.",
    }),
  }),
});

export const batchUpdate = defineFunction({
  ...writes,
  description:
    "Applies Google Docs batchUpdate requests as Google spells them, for what the other functions do not cover, such as headers, footers, table rows or deleting bullets. Each request is an object with one key, such as { insertText: { text, location: { index } } }; they apply in order, all or none. See developers.google.com/workspace/docs/api/reference/rest/v1/documents/request.",
  error: Failure,
  id: "google-docs::documents::batch-update",
  input: Schema.Struct({
    account,
    document_id: documentId,
    required_revision_id: requiredRevisionId,
    requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(
      Schema.isMinLength(1)
    ),
  }),
  output: Schema.Struct({
    ...editedFields,
    replies: Schema.Array(Schema.Unknown).annotate({
      description:
        "One reply per request, in order, as Google gives them; most are empty, some carry the id of what they made.",
    }),
  }),
});
