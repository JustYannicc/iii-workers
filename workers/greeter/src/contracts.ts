// What the worker offers: ids, typed input and output, typed failures. The engine shows the
// JSON Schemas derived from these, and a worker that calls them imports this file
// (`import { greet } from "greeter/contracts"`).
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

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
  description:
    "Greets the given name and shows the greeting in a view. Used to check the engine end to end.",
  error: BlankName,
  id: "greeter::greet",
  input: Name,
  output: Message,
  // It changes nothing, so the view may call it again.
  readOnly: true,
  // MCP hosts show views/greet.html with the result.
  view: "greet",
});

export const shout = defineFunction({
  description: "Puts a message in capitals. Only the greeting's view calls it.",
  id: "greeter::shout",
  input: Message,
  output: Message,
  readOnly: true,
  // Only the app's views call it; MCP hosts hide it from the model.
  visibility: ["app"],
});

export const welcome = defineFunction({
  description:
    "Greets the given name through greeter::greet and welcomes them. Used to follow a call across functions.",
  // Its own failure, and greeter::greet failing for any other reason (timed out, not running).
  error: Schema.Union([BlankName, CallFailed]),
  id: "greeter::welcome",
  input: Name,
  output: Message,
});
