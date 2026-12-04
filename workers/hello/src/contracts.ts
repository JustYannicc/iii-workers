// What the worker offers: ids, typed input and output, typed failures. The engine shows the
// JSON Schemas derived from these, and a worker that calls them imports this file.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

export class BlankName extends Schema.TaggedError<BlankName>()("BlankName", {
  given: Schema.String,
}) {
  override get message() {
    return `Expected a name, got ${JSON.stringify(this.given)}`;
  }
}

const Name = Schema.Struct({
  name: Schema.String.annotate({ description: "Who to greet" }),
});
const Message = Schema.Struct({ message: Schema.String });

export const greet = defineFunction({
  description: "Greets the given name. Used to check the engine end to end.",
  error: BlankName,
  id: "hello::greet",
  input: Name,
  output: Message,
});

export const welcome = defineFunction({
  description:
    "Greets the given name through hello::greet and welcomes them. Used to follow a call across functions.",
  error: BlankName,
  id: "hello::welcome",
  input: Name,
  output: Message,
});
