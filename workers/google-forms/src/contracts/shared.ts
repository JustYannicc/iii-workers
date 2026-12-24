/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures every Forms contract may name. */
// What every Forms contract shares: the account, the form id, failures, and the shape of a form.
import { Id } from "connect/service";
import { Schema } from "effect";

import { service } from "../service.ts";

/** What any Google Forms function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

export const formId = Id.annotate({
  description:
    "The form's id, as in docs.google.com/forms/d/<id>/edit. Not the id in a responder link (/forms/d/e/…).",
});

/** Whether the form is published, and whether it takes answers. */
export const Published = Schema.Struct({
  accepting_responses: Schema.Boolean,
  published: Schema.Boolean,
});
export type Published = typeof Published.Type;

/** The kinds of form item, each one field of Google's Item, and what the worker calls them. */
export const KINDS = [
  ["questionItem", "question"],
  ["questionGroupItem", "question_group"],
  ["pageBreakItem", "page_break"],
  ["textItem", "text"],
  ["imageItem", "image"],
  ["videoItem", "video"],
] as const;

export const Item = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  kind: Schema.Literals([...KINDS.map(([, kind]) => kind), "other"]),
  question_ids: Schema.Array(Schema.String).annotate({
    description:
      "The ids answers name this item's questions by (question_id in google-forms::responses::*): one for a question, one per row for a grid, none for anything else.",
  }),
  title: Schema.NullOr(Schema.String),
});

export const Form = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  document_title: Schema.NullOr(Schema.String).annotate({
    description: "The name the form has in Drive.",
  }),
  edit_link: Schema.String,
  email_collection: Schema.NullOr(
    Schema.Literals(["none", "verified", "responder_input"])
  ).annotate({
    description:
      "Whether it collects addresses: none, verified (of the signed-in responder) or responder_input (typed in); null when Google does not say.",
  }),
  embed_link: Schema.NullOr(Schema.String).annotate({
    description: "The responder link to put in an <iframe> on a web page.",
  }),
  id: Schema.String,
  is_quiz: Schema.Boolean,
  items: Schema.Array(Item),
  linked_sheet_id: Schema.NullOr(Schema.String).annotate({
    description: "The spreadsheet the answers are collected in, if any.",
  }),
  publish_state: Schema.NullOr(Published).annotate({
    description:
      "null for a legacy form, which cannot be published or closed through the API.",
  }),
  responder_link: Schema.NullOr(Schema.String).annotate({
    description: "Where people answer the form.",
  }),
  revision_id: Schema.NullOr(Schema.String),
  title: Schema.String,
});
export type Form = typeof Form.Type;

/** What one request replaced. */
export const Before = Schema.NullOr(
  Schema.Struct({
    fields: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description:
          "Each field updateMask named, with its value before, as Google has it; null when it had none, or is false, which Google does not tell apart.",
      })
    ),
    index: Schema.optionalKey(
      Schema.Int.annotate({ description: "Where a moved item was." })
    ),
    item_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  })
);
export type Before = typeof Before.Type;

/** What a change answers: the form, and its revision after the change. */
export const Changed = Schema.Struct({
  id: Schema.String,
  revision_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The form's revision after the change; pass as required_revision_id to change it only if nobody did since.",
  }),
});

/**
 * Something a person can do in Google Forms that Google's API does not offer. The function stands
 * under the name it will keep, and says which route will do it.
 */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `Not offered yet: ${this.capability}. Planned route: ${this.route}.`;
  }
}

/** A form has no item with this id. */
export class ItemNotFound extends Schema.TaggedError<ItemNotFound>()(
  "ItemNotFound",
  { form_id: Schema.String, item_id: Schema.String }
) {
  override get message() {
    return `The form ${this.form_id} has no item ${this.item_id}.`;
  }
}
