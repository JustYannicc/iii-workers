// How a function that runs without asking refuses what belongs to one that asks: before anything is
// changed, naming that one.
import { Schema } from "effect";

/** Projects are below the one to archive; what goes with it cannot be brought back whole. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  id: Schema.String,
}) {
  override get message() {
    return `Nothing was changed: projects are below ${this.id}, and what is archived with it cannot be brought back whole. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}
