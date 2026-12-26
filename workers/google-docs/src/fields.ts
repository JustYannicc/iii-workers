/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name. */
// The fields the functions share: which account and document, where in it, and what an edit
// answers. Indexes are Google's: UTF-16 code units from the start of the body, which starts at 1.
import { Id } from "connect/service";
import { Schema } from "effect";
import { line, nothing, exact } from "person-approval/line";

import { googleObject } from "./google-fields.ts";
import { service } from "./service.ts";

export const { account, Failure } = service;

/** The document has no tab with the id asked for. */
export class TabNotFound extends Schema.TaggedError<TabNotFound>()(
  "TabNotFound",
  { tab_id: Schema.String, tabs: Schema.Array(Schema.String) }
) {
  override get message() {
    return `The document has no tab ${this.tab_id}; its tabs are ${this.tabs.join(", ") || "none"}.`;
  }
}

/**
 * Google's API offers no way to do this yet. The function is here so the gap shows: it names the
 * route planned for it.
 */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  planned_route: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${this.capability}: ${this.reason} Planned route: ${this.planned_route}`;
  }
}

/** A regular expression that took too long, as some can on some text. */
export class PatternTooSlow extends Schema.TaggedError<PatternTooSlow>()(
  "PatternTooSlow",
  { milliseconds: Schema.Int }
) {
  override get message() {
    return `The pattern took longer than ${this.milliseconds} ms and was stopped; write it without nested repetition such as (a+)+.`;
  }
}

/** The document has no header, footer or footnote with that id. */
export class SegmentNotFound extends Schema.TaggedError<SegmentNotFound>()(
  "SegmentNotFound",
  { segment_id: Schema.String }
) {
  override get message() {
    return `The tab has no header, footer or footnote ${this.segment_id}; google-docs::documents::get lists their ids.`;
  }
}

export const documentId = Id.annotate({
  description:
    "The document's id, as in its address docs.google.com/document/d/<id>/edit.",
});

/** The document an edit goes into. */
export const editedDocumentId = Id.annotate({
  description:
    "The document's id, as in its address docs.google.com/document/d/<id>/edit. One published to the web shows the edit there by itself, unless whoever published it turned that off.",
});

export const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const tabId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Which tab, for a document with tabs (google-docs::documents::text lists them). The first tab when left out.",
  })
);

export const segmentId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Work in this header, footer or footnote (its id, from google-docs::documents::get or the function that made it) instead of the body.",
  })
);

/**
 * Kept as a field that takes only false, not left out: a field a contract does not know is dropped,
 * so a call that asks for a suggestion would make the edit.
 */
export const suggest = Schema.optionalKey(
  Schema.Literal(false).annotate({
    description:
      "Only false. To propose a change for the document's editors to accept or reject, use google-docs::suggestions::create, which needs the person's approval: Google may email the document's owner.",
  })
);

/** The same for an edit that Google does not take as a suggestion at all. */
export const neverSuggested = Schema.optionalKey(
  Schema.Literal(false).annotate({
    description: "Only false: this edit cannot be made as a suggestion.",
  })
);

export const tabIds = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description: "Only these tabs. Every tab when left out.",
  })
);

export const requiredRevisionId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Edit only if the document is still at this revision_id (from google-docs::documents::get, google-docs::documents::text or the last edit); otherwise Google refuses with 400 and nothing changes. Leave out to edit whatever is there now.",
  })
);

export const fromIndex = Schema.optionalKey(
  Index.annotate({
    description:
      "Start at this index, the next_index of the answer before. The start of the body when left out.",
  })
);

/** An index given to Google: from 1 in the body, from 0 in a header, footer or footnote. */
const Place = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Where a range starts and ends, with the end after the start. */
export const rangeFields = {
  end_index: Place.annotate({
    description: "Where the range ends; the character at it is not included.",
  }),
  start_index: Place.annotate({
    description:
      "Where the range starts, included: from 1 in the body, from 0 in a header, footer or footnote.",
  }),
};

export const rangeChecked = Schema.makeFilter(
  (input: { readonly start_index: number; readonly end_index: number }) =>
    input.end_index > input.start_index || {
      issue: "end_index must be greater than start_index",
      path: ["end_index"],
    }
);

/** A style with something in it, or fields naming what to reset. */
export const styleChecked = Schema.makeFilter(
  (input: {
    readonly style: Readonly<Record<string, unknown>>;
    readonly fields?: string;
  }) =>
    Object.keys(input.style).length > 0 ||
    (input.fields ?? "") !== "" || {
      issue: "give style at least one field, or name in fields what to reset",
      path: ["style"],
    }
);

/** Exactly one of a named range's name or its id. */
export const oneTarget = Schema.makeFilter(
  (input: { readonly name?: string; readonly named_range_id?: string }) =>
    (input.name === undefined) !== (input.named_range_id === undefined) ||
    "give either name or named_range_id, not both and not neither"
);

export const namedRangeTarget = {
  name: Schema.optionalKey(
    Schema.String.annotate({
      description: "Every named range with this name.",
    })
  ),
  named_range_id: Schema.optionalKey(
    Schema.String.annotate({
      description: "The one named range with this id, as created.",
    })
  ),
};

/** What a deletion says of the way back. */
export const HISTORY =
  "A person can bring back an earlier version under File > Version history, which no function here can do; Google does not say whether comments and suggestions on what was removed come back with it.";

/** The document by its title, which is read again before anything reaches anyone. */
export const documentTitle = Schema.NonEmptyString.annotate({
  description:
    "The document's title as google-docs::documents::text or google-docs::comments::list gives it, for the person approving the call. Another one is refused.",
});

const revisionId = Schema.NullOr(Schema.String).annotate({
  description:
    "The document's revision after the edit; pass it as required_revision_id to make sure nobody changed the document before your next edit.",
});

/** What every edit answers. */
export const editedFields = {
  document_id: Schema.String,
  revision_id: revisionId,
  suggestion_ids: Schema.Array(Schema.String).annotate({
    description:
      "The suggestions this edit made; empty unless it was sent with suggest.",
  }),
};
export const Edited = Schema.Struct(editedFields);
export type Edited = typeof Edited.Type;

/** A tab of a document; tabs can hold tabs. */
export const Tab = Schema.Struct({
  nesting_level: Schema.Int,
  parent_tab_id: Schema.NullOr(Schema.String),
  tab_id: Schema.String,
  title: Schema.String,
});
export type Tab = typeof Tab.Type;

export const SuggestionsViewMode = Schema.Literals([
  "DEFAULT_FOR_CURRENT_ACCESS",
  "SUGGESTIONS_INLINE",
  "PREVIEW_SUGGESTIONS_ACCEPTED",
  "PREVIEW_WITHOUT_SUGGESTIONS",
]);

/** Exactly one of a comment thread or a suggestion thread. */
export const oneThread = Schema.makeFilter(
  (input: { readonly comment_id?: string; readonly suggestion_id?: string }) =>
    (input.comment_id === undefined) !== (input.suggestion_id === undefined) ||
    "give either comment_id or suggestion_id, not both and not neither"
);

export const threadFields = {
  comment_id: Schema.optionalKey(
    Schema.String.annotate({ description: "The comment thread." })
  ),
  suggestion_id: Schema.optionalKey(
    Schema.String.annotate({
      description: "The suggestion thread, to talk about a suggestion.",
    })
  ),
};

/** Which document, at which revision, and whether as a suggestion: what every edit takes. */
export const target = {
  account,
  document_id: editedDocumentId,
  required_revision_id: requiredRevisionId,
  suggest,
  tab_id: tabId,
};

/** An edit that can also be made in a header, footer or footnote. */
export const inSegment = { ...target, segment_id: segmentId };

/**
 * An edit that cannot be a suggestion: Google refuses some requests in Suggesting mode (tabs, named
 * ranges, column widths, deleting headers and footers), and this worker offers suggestions only
 * for the document's content and formatting.
 */
export const plain = {
  account,
  document_id: editedDocumentId,
  required_revision_id: requiredRevisionId,
  suggest: neverSuggested,
  tab_id: tabId,
};

export const insertAt = Schema.optionalKey(
  Place.annotate({
    description:
      "The index to insert at, inside an existing paragraph. The end of the body (or of the segment) when left out.",
  })
);

export const styleOf = (type: string, example: string) =>
  googleObject(type).annotate({
    description: `The style to set, in Google's own field names, such as ${example}.`,
  });

export const fieldMask = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Which fields of style to set, comma-separated, such as bold,italic; a field named here but left out of style is reset, and * names them all. The fields given in style when left out. Give one that holds others, such as a border, with all it holds: Google does not say that it keeps the rest.",
  })
);

/** A table, by the index it starts at (google-docs::documents::text lists them). */
export const tableStart = Index.annotate({
  description:
    "Where the table starts, as start_index in the tables of google-docs::documents::text (with segment_id for a table in a header, footer or footnote).",
});

/** A count from zero, such as a row or column of a table. */
export const Position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** The index to insert at, which must be given. */
export const insertIndex = Place.annotate({
  description:
    "The index to insert at, inside an existing paragraph: from 1 in the body, from 0 in a header, footer or footnote.",
});

/** Where in a document something goes, as the person approving it reads it. */
export const placed = (place: {
  readonly index?: number;
  readonly segment_id?: string;
  readonly tab_id?: string;
}) =>
  line`${place.index === undefined ? nothing : line`, at character ${place.index}`}${place.tab_id === undefined ? nothing : line`, tab ${exact(place.tab_id)}`}${place.segment_id === undefined ? nothing : line`, header, footer or footnote ${exact(place.segment_id)}`}`;

/** An edit in the body or a segment that Google cannot make as a suggestion. */
export const plainInSegment = { ...plain, segment_id: segmentId };
