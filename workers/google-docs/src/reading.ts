/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The contracts that read a document: its text with indexes, Google's own JSON, finding text, and
// counting words. Each reads the document once.
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  documentId,
  Failure,
  fromIndex,
  Index,
  PatternTooSlow,
  Position,
  SegmentNotFound,
  SuggestionsViewMode,
  Tab,
  tabId,
  TabNotFound,
} from "./fields.ts";

const NextIndex = Schema.NullOr(Index).annotate({
  description:
    "Pass as from_index to read on; null when the answer reached the end of the body.",
});

const suggestions = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "There when what was read holds suggested edits nobody decided on: suggested and old text are both in it. What that means here, and how to read one version.",
  })
);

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
  suggestions,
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

const Cell = Schema.NullOr(
  Schema.Struct({
    column: Schema.Int,
    row: Schema.Int,
    table_start_index: Schema.Int,
  })
).annotate({
  description:
    "The table cell the paragraph is in, rows and columns counted from 0; null outside tables.",
});

export const Table = Schema.Struct({
  columns: Schema.Int,
  end_index: Schema.Int,
  rows: Schema.Int,
  start_index: Schema.Int.annotate({
    description: "Where the table starts; the table functions take it.",
  }),
});

const suggestionsViewMode = Schema.optionalKey(
  SuggestionsViewMode.annotate({
    description:
      "How suggested changes are shown: inline, as if accepted, or as if rejected. DEFAULT_FOR_CURRENT_ACCESS when left out; an answer with both versions in it says so under suggestions.",
  })
);

export const Paragraph = Schema.Struct({
  cell: Cell,
  end_index: Position,
  start_index: Position.annotate({
    description: "From 1 in the body, from 0 in a header, footer or footnote.",
  }),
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
  title: "Show how a document is built",
  ...reads,
  description:
    "Reads a Google Doc as Google's own JSON: the body's structural elements with every index, the document style, its named ranges and its tabs. A long document comes in parts: pass next_index back as from_index. For the words alone use google-docs::documents::text.",
  error: Schema.Union([Failure, ...toolFailures, TabNotFound]),
  id: "google-docs::documents::get",
  input: Schema.Struct({
    account,
    document_id: documentId,
    from_index: fromIndex,
    suggestions_view_mode: suggestionsViewMode,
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
        "named_ranges or footnote_ids were longer than a quarter of an answer and were cut: there are more than these.",
    }),
    named_ranges: Schema.Array(NamedRange).annotate({
      description:
        "The tab's named ranges. These, the style and the header, footer and footnote ids come with the first part only, when from_index is left out.",
    }),
  }),
});

export const getText = defineFunction({
  title: "Read a document",
  ...reads,
  description:
    "Reads the text of a Google Doc paragraph by paragraph, each with its start and end index, so an edit can name a range. Paragraphs inside tables are included. A long document comes in parts: pass next_index back as from_index.",
  error: Schema.Union([Failure, ...toolFailures, TabNotFound, SegmentNotFound]),
  id: "google-docs::documents::text",
  input: Schema.Struct({
    account,
    document_id: documentId,
    from_index: fromIndex,
    suggestions_view_mode: suggestionsViewMode,
    segment_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Read this header, footer or footnote (an id from google-docs::documents::get) instead of the body.",
      })
    ),
    tab_id: tabId,
  }),
  output: Schema.Struct({
    ...read,
    paragraphs: Schema.Array(Paragraph),
    tables: Schema.Array(Table).annotate({
      description:
        "The tables of the body, or of the header, footer or footnote read, in order, whatever part this is.",
    }),
  }),
});

export const findText = defineFunction({
  title: "Find text in a document",
  ...reads,
  description:
    "Finds text in a Google Doc, as Edit > Find does, and answers where each match starts and ends, so an edit can name it. Matches inside one paragraph only.",
  error: Schema.Union([
    Failure,
    ...toolFailures,
    TabNotFound,
    SegmentNotFound,
    PatternTooSlow,
  ]),
  id: "google-docs::text::find",
  input: Schema.Struct({
    account,
    document_id: documentId,
    find: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
    match_case: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "false unless given." })
    ),
    regex: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "find is a regular expression (JavaScript's), false unless given.",
      })
    ),
    segment_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Read this header, footer or footnote (an id from google-docs::documents::get) instead of the body.",
      })
    ),
    tab_id: tabId,
  }).check(
    Schema.makeFilter(
      (input: { readonly find: string; readonly regex?: boolean }) => {
        if (input.regex !== true) {
          return true;
        }
        try {
          return new RegExp(input.find, "u").source !== "" || "find is empty";
        } catch {
          return { issue: "find is not a regular expression", path: ["find"] };
        }
      }
    )
  ),
  output: Schema.Struct({
    cut: Schema.Boolean.annotate({
      description:
        "There were more than 1000 matches, more matched text than the textMaxChars setting, or more than one answer holds; these are the first.",
    }),
    matches: Schema.Array(
      Schema.Struct({
        end_index: Schema.Int,
        start_index: Schema.Int,
        text: Schema.String.annotate({
          description:
            "The text matched, of a very long match only its beginning.",
        }),
      })
    ),
    revision_id: Schema.NullOr(Schema.String),
    suggestions,
  }),
});

export const countDocument = defineFunction({
  title: "Count a document's words",
  ...reads,
  description:
    "Counts the words, characters and paragraphs of a Google Doc's body, or one tab's, as Tools > Word count does.",
  error: Schema.Union([Failure, ...toolFailures, TabNotFound]),
  id: "google-docs::documents::count",
  input: Schema.Struct({ account, document_id: documentId, tab_id: tabId }),
  output: Schema.Struct({
    characters: Schema.Int,
    characters_excluding_spaces: Schema.Int,
    paragraphs: Schema.Int,
    suggestions,
    words: Schema.Int,
  }),
});
