// What a filter matches and does, as the functions about filters take and give it.
import { Schema } from "effect";

const text = (description: string) =>
  Schema.optionalKey(Schema.String.annotate({ description }));

export const criteria = {
  exclude_chats: Schema.optionalKey(Schema.Boolean),
  from: text("The sender's name or address, or part of it."),
  has_attachment: Schema.optionalKey(Schema.Boolean),
  negated_query: text("A Gmail search the message must not match."),
  query: text(
    "A Gmail search the message must match, as in Gmail's search box."
  ),
  size: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Bytes of the whole message, with size_comparison.",
    })
  ),
  size_comparison: Schema.optionalKey(Schema.Literals(["larger", "smaller"])),
  subject: text("A phrase in the subject."),
  to: text("A recipient's name or address (To, Cc or Bcc), or part of it."),
};

/** What a filter matches, null for what it does not ask. */
export const Criteria = Schema.Struct({
  exclude_chats: Schema.NullOr(Schema.Boolean),
  from: Schema.NullOr(Schema.String),
  has_attachment: Schema.NullOr(Schema.Boolean),
  negated_query: Schema.NullOr(Schema.String),
  query: Schema.NullOr(Schema.String),
  size: Schema.NullOr(Schema.Int),
  size_comparison: Schema.NullOr(Schema.String),
  subject: Schema.NullOr(Schema.String),
  to: Schema.NullOr(Schema.String),
});

export const Filter = Schema.Struct({
  add_label_ids: Schema.Array(Schema.String),
  criteria: Criteria,
  forward: Schema.NullOr(Schema.String).annotate({
    description: "Where the filter forwards messages to.",
  }),
  id: Schema.String,
  remove_label_ids: Schema.Array(Schema.String),
});

/** What a filter does with a mail, its labels aside. */
export const doing = {
  archive: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Skip the inbox." })
  ),
  forward: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Forward matching mail to this address. It must already be a verified forwarding address of the account (gmail::settings::forwarding-addresses::list); adding one is done in Gmail.",
    })
  ),
  mark_read: Schema.optionalKey(Schema.Boolean),
  star: Schema.optionalKey(Schema.Boolean),
};
