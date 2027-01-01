/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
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

/** `greeter::compose` was called while no model is set: the setting `model` is empty. */
export class NoModel extends Schema.TaggedError<NoModel>()("NoModel", {
  setting: Schema.String,
}) {
  override get message() {
    return `No model is set: put a model id from router::models::list in the setting ${this.setting}`;
  }
}

/** The model did not answer: `reason` is the router's failure, as `effect/ai` names it. */
export class ModelFailed extends Schema.TaggedError<ModelFailed>()(
  "ModelFailed",
  { reason: Schema.String }
) {
  override get message() {
    return `The model did not answer: ${this.reason}`;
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
  // What a person calls it; the description is for agents.
  title: "Greet someone",
  // MCP hosts show views/greet.html with the result.
  view: "greet",
});

export const shout = defineFunction({
  description: "Puts a message in capitals. Only the greeting's view calls it.",
  id: "greeter::shout",
  input: Message,
  output: Message,
  // Its view calls it through mcp-apps, where every call is an agent's: it refuses no caller, said
  // on purpose. A function only the worker and its console page call says callers: "app", and the
  // door never offers it. That also says it acts on who calls it (callerBound); a function whose
  // handler reads its caller some other way says so itself.
  callers: "any",
  readOnly: true,
  title: "Put a message in capitals",
  // MCP hosts hide it from the model. A listing hint only: it refuses nobody.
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
  // It changes nothing either; a function that does says in whose name (`onBehalf`).
  readOnly: true,
  title: "Welcome someone",
});

export const compose = defineFunction({
  description:
    "Asks a model, through the engine's model router, for a one-line greeting for the given name.",
  error: Schema.Union([BlankName, NoModel, ModelFailed]),
  id: "greeter::compose",
  // Not readOnly although it changes nothing: every call spends the deployment's tokens. So it
  // says in whose name it acts: nobody else's. It sends nothing to anyone and costs the person
  // nothing.
  input: Name,
  onBehalf: "nobody_else",
  output: Message,
  title: "Write a greeting with a model",
});

/** `greeter::on-greeted`: someone was greeted. What happened, never more than a subscriber needs. */
export const Greeted = Schema.Struct({
  event_id: Schema.NonEmptyString.annotate({
    description: "The greeting call, the same on every delivery.",
  }),
  name: Schema.String.annotate({ description: "Who was greeted" }),
  word: Schema.String.annotate({ description: "The greeting word used" }),
});

// An event is a function only its worker calls (`private`) and others observe, as iii's own are
// (`email::on-new-mail`, `state::on-changed`): its input is what every observer receives.
export const greeted = defineFunction({
  description:
    "Called by greeter each time greeter::greet greets someone. Observe it, filtering on input.name; only greeter calls it.",
  id: "greeter::on-greeted",
  input: Greeted,
  output: Greeted,
  private: true,
  // An event's title says what happened.
  title: "Someone was greeted",
});
