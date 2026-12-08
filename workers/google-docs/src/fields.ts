/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name. */
// The fields the functions share: which account and document, where in it, and what an edit
// answers. Indexes are Google's: UTF-16 code units from the start of the body, which starts at 1.
import { Schema } from "effect";
import { Id } from "signalbox-connect/service";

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

export const documentId = Id.annotate({
  description:
    "The document's id, as in its address docs.google.com/document/d/<id>/edit.",
});

export const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const tabId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Which tab, for a document with tabs (google-docs::documents::text lists them). The first tab when left out.",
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

/** Where a range starts and ends, with the end after the start. */
export const rangeFields = {
  end_index: Index.annotate({
    description: "Where the range ends; the character at it is not included.",
  }),
  start_index: Index.annotate({
    description: "Where the range starts, included.",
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

const revisionId = Schema.NullOr(Schema.String).annotate({
  description:
    "The document's revision after the edit; pass it as required_revision_id to make sure nobody changed the document before your next edit.",
});

/** What every edit answers. */
export const editedFields = {
  document_id: Schema.String,
  revision_id: revisionId,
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
