// How a function that runs without asking refuses what belongs to one that asks: before anything is
// changed, naming that one.
import { Schema } from "effect";

/** Why each asks, in words that hold nothing of the person's. */
const WHY = {
  below_another:
    "is below another project, and comes back below none: its place there is lost",
  others_lose_it:
    "is a workspace's project, or Todoist does not say whose it is, so it would go away for others too",
  others_see_it:
    "is a workspace's project, or Todoist does not say whose it is, so others would see it again",
  projects_below:
    "has projects below it, and what is archived with it cannot be brought back whole",
  tasks_open:
    "has open tasks: archiving completes them, and they stay completed when it comes back",
} as const;

/** What the call would do reaches others, or cannot be taken back whole. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that needs approval for this call. If it is unavailable, ask the person to make the change in Todoist.",
  }),
  id: Schema.String,
  reason: Schema.Literals([
    "below_another",
    "others_lose_it",
    "others_see_it",
    "projects_below",
    "tasks_open",
  ]).annotate({
    description:
      "below_another: the project to archive is a sub-project. projects_below: other projects are below the one to archive. tasks_open: the section to archive has open tasks. others_lose_it: the project to archive is a workspace's, or may be. others_see_it: the project to unarchive is a workspace's, or may be.",
  }),
}) {
  override get message() {
    return `Nothing was changed: ${this.id} ${WHY[this.reason]}. ${this.function_id} needs approval for this call. If it is unavailable, ask the person to make the change in Todoist.`;
  }
}
