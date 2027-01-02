/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A change somebody clicked on a page of iii's console, as <worker>::items::change takes it. Beside
// format.ts, so that a worker's contracts and a page can name it without Node.
import * as Schema from "effect/Schema";

const Json = Schema.Record(Schema.String, Schema.Json);

/**
 * What a click may change without an approval. small: what every worker lists in its code as such, a
 * comment or a label, and nothing that may start something. all: everything the page offers.
 */
export const CLICKS_CHANGE = ["off", "small", "all"] as const;
export type ClicksChange = (typeof CLICKS_CHANGE)[number];

/** The worker did not even try the change: the service was asked for nothing, and nothing changed. */
export class ChangeRefused extends Schema.TaggedError<ChangeRefused>()(
  "ChangeRefused",
  {
    code: Schema.Literals([
      "changed",
      "forbidden",
      "invalid",
      "needs_approval",
      "unavailable",
      "unsupported",
    ]).annotate({
      description:
        "changed: what the page showed beside the change is otherwise by now, or the call does not say what it showed. forbidden: the call did not come from a page of iii's console, or came with something of a chat. invalid: this change does not take that input. needs_approval: a click is not enough for this one: it is none of the small changes, it may start something, or too many were made in a short time. unavailable: it could not be written down or checked just now. unsupported: the worker's setting console_changes is off.",
    }),
    said: Schema.String.annotate({ description: "A sentence for a person." }),
  }
) {
  override get message() {
    return `${this.code}: ${this.said}`;
  }
}

/** The input: what to do, what was fixed when the item was read, and beside them what was filled in. */
export const changeInput = <const Names extends readonly string[]>(
  names: Names
) =>
  Schema.StructWithRest(
    Schema.Struct({
      do: Schema.Literals(names).annotate({
        description:
          "Which change. Each stands for one function of this worker and takes only that function's fields for it.",
      }),
      fixed: Json.annotate({
        description:
          "The fields the worker's items::read fixed. What stands beside do and fixed was filled in on the page, and counts only where fixed does not have it.",
      }),
    }),
    [Json]
  );

/** What the function behind the change answered, field by field, beside which change it was. */
export const changeOutput = Schema.StructWithRest(
  Schema.Struct({ do: Schema.String }),
  [Json]
);

/** One change that was made from a page, without a word of what was written. */
export const Clicked = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  at: Schema.String.annotate({ description: "When, as an ISO date." }),
  became: Schema.Literals(["done", "failed", "sent"]).annotate({
    description:
      "done: the service took it. failed: it did not, or gave no answer, so it may have been made all the same. sent: nobody knows yet, or the worker ended before it did.",
  }),
  do: Schema.String.annotate({ description: "Which change." }),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description: "The item, as items::read takes it.",
    })
  ),
  label: Schema.optionalKey(
    Schema.String.annotate({ description: "What people call it: !12, SHOP-7." })
  ),
  scope: Schema.optionalKey(
    Schema.String.annotate({ description: "The project it is in." })
  ),
});
export type Clicked = typeof Clicked.Type;

export const clicksOutput = Schema.Struct({
  clicks: Schema.Array(Clicked).annotate({
    description: "What was changed from the console, the newest first.",
  }),
  held_until: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Until then every change needs an approval: too many were made from the console in a short time.",
    })
  ),
});
