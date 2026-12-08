// A person's own labels: made, renamed or shown differently, and deleted. System labels (INBOX,
// STARRED and the rest) cannot be changed; Gmail refuses.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

const looks = {
  background_color: opt(
    Schema.String.annotate({
      description:
        "A hex colour from Gmail's palette, such as #fb4c2f; Gmail refuses others. Give both colours.",
    })
  ),
  label_list_visibility: opt(
    Schema.Literals(["labelShow", "labelShowIfUnread", "labelHide"]).annotate({
      description: "Whether the label shows in Gmail's list of labels.",
    })
  ),
  message_list_visibility: opt(
    Schema.Literals(["show", "hide"]).annotate({
      description: "Whether the label shows on messages in a list.",
    })
  ),
  text_color: opt(Schema.String),
};

export const LabelMade = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.Literals(["system", "user"]),
});

export const createLabel = defineFunction({
  ...writes,
  description:
    "Makes a label in a Gmail account. A / in the name nests it under another, as Receipts/2026.",
  error: Failure,
  id: "gmail::labels::create",
  input: Schema.Struct({ ...looks, account, name: Schema.NonEmptyString }),
  output: LabelMade,
});

export const updateLabel = defineFunction({
  ...writes,
  description:
    "Renames a label of a Gmail account or changes how it shows; only the fields given change.",
  error: Failure,
  id: "gmail::labels::update",
  input: Schema.Struct({
    ...looks,
    account,
    id: Id,
    name: opt(Schema.NonEmptyString),
  }),
  output: LabelMade,
});

export const deleteLabel = defineFunction({
  ...writes,
  description:
    "Deletes a label of a Gmail account and takes it off every message; the messages stay.",
  error: Failure,
  id: "gmail::labels::delete",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({ id: Schema.String }),
});
