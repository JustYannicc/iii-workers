/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Google Forms function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

const formId = Id.annotate({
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
  title: Schema.NullOr(Schema.String),
});

export const Form = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  document_title: Schema.NullOr(Schema.String).annotate({
    description: "The name the form has in Drive.",
  }),
  edit_link: Schema.String,
  id: Schema.String,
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

export const getForm = defineFunction({
  ...reads,
  description:
    "Reads one Google Form: its title, description, whether it is published and taking answers, where people answer it, and its questions and sections by title. Not its answers.",
  error: Failure,
  id: "forms::forms::get",
  input: Schema.Struct({ account, id: formId }),
  output: Form,
});

export const setPublishSettings = defineFunction({
  ...writes,
  description:
    "Publishes or unpublishes a Google Form, and opens or closes it for answers. An unpublished form takes no answers. Legacy forms are refused.",
  error: Failure,
  id: "forms::forms::set-publish-settings",
  input: Schema.Struct({
    accepting_responses: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether the form takes answers; the same as published unless given. Ignored when published is false.",
      })
    ),
    account,
    id: formId,
    published: Schema.Boolean.annotate({
      description: "Whether the form is published and visible to others.",
    }),
  }),
  output: Schema.Struct({ id: Schema.String, ...Published.fields }),
});
