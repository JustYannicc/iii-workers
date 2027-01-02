// A change somebody clicked on a page of iii's console, as <worker>::items::change takes it. Beside
// format.ts, so that a worker's contracts and a page can name it without Node.
import * as Schema from "effect/Schema";

const Json = Schema.Record(Schema.String, Schema.Json);

/** The worker did not even try the change: the service was asked for nothing, and nothing changed. */
export class ChangeRefused extends Schema.TaggedError<ChangeRefused>()(
  "ChangeRefused",
  {
    code: Schema.Literals([
      "changed",
      "forbidden",
      "invalid",
      "unsupported",
    ]).annotate({
      description:
        "changed: what the page showed beside the change is otherwise by now, or the call does not say what it showed. forbidden: the call did not come from a page of iii's console, or came with something of a chat. invalid: this change does not take that input. unsupported: the worker's setting console_changes is off.",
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
