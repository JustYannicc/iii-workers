// How a function that runs without asking refuses what belongs to one that asks: before anything is
// sent, naming that one. What reaches a person, shows others what they could not see, or takes a
// whole board away from them, waits for the person's approval; the mark is fixed per function, so
// the two are apart.
import { Schema } from "effect";

const WHY = {
  archives_shared:
    "others are on the board or can see it, as admins of its Workspace may, or Trello does not say, and it would go away for them too",
  assigns: "Trello tells whoever an item is assigned to",
  members:
    "Trello tells whoever is put on the card, and it is taken from whoever is taken off",
  mentions:
    "the text has an @ before a name, and Trello tells whoever an item mentions",
  moves_workspace: "another Workspace's people can then see the board",
  other_audience:
    "others could then see the board who cannot now, or no longer see it",
  other_board: "it is another board, whose members then see what goes there",
  reopens:
    "others are on the board or can see it, as admins of its Workspace may, or Trello does not say; bringing it back gives it back to them, and can cost the Workspace money",
  shared_board:
    "others are on the board or can see it, as admins of its Workspace may, or Trello does not say, and they are told or shown",
} as const;

export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that needs approval for this call. If it is unavailable, ask the person to make the change in Trello.",
  }),
  id: Schema.optionalKey(Schema.String).annotate({
    description: "What the call names; left out when it makes something new.",
  }),
  reason: Schema.Literals([
    "archives_shared",
    "assigns",
    "members",
    "mentions",
    "moves_workspace",
    "other_audience",
    "other_board",
    "reopens",
    "shared_board",
  ]),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} needs approval for this call. If it is unavailable, ask the person to make the change in Trello.`;
  }
}
