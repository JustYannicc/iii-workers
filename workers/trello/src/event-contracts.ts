/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a connected Trello account reports by itself: something that happened to a card on one of the
// person's boards. Trello's ids and times only: no card, list, text, person or short link is named.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

/** `trello::on-card-changed`: one thing that happened to one card. */
export const CardChanged = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected Trello account that sees it.",
  }),
  at: Schema.String.annotate({
    description: "When it happened, by Trello's clock (RFC 3339, UTC).",
  }),
  board_id: Id.annotate({ description: "The board it happened on." }),
  by_account: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether it was done as this account: by the person, an app of theirs, or this worker. Left out when Trello does not say who did it.",
    })
  ),
  card_id: Id.annotate({
    description:
      "The card, for trello::cards::get. After deleted, and often after left, Trello does not answer for it any more.",
  }),
  comment_id: Schema.optionalKey(
    Id.annotate({
      description:
        "With kind commented: the comment, as trello::comments::list names it.",
    })
  ),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the card and Trello's id of what was done.",
  }),
  from_list_id: Schema.optionalKey(
    Id.annotate({
      description:
        "With kind moved, within a board: the list the card was in before.",
    })
  ),
  kind: Schema.Literals([
    "created",
    "moved",
    "left",
    "commented",
    "done",
    "archived",
    "restored",
    "deleted",
    "changed",
  ]).annotate({
    description:
      "created: new, copied, sent in by email, or made from a checklist item. moved: to another list, or here from another board. left: taken from this board to another. commented: a new comment. done: marked complete. archived and restored: put away and brought back. deleted: gone for good. changed: its title, description, dates or cover, a member, checklist or attachment, or a tick. One update that does several things is the first of archived or restored, done, moved, changed.",
  }),
  list_id: Schema.optionalKey(
    Id.annotate({
      description:
        "The list the card was in right after it, or was taken from with left and deleted. Left out when Trello does not say.",
    })
  ),
});
export type CardChanged = typeof CardChanged.Type;

// An event of iii's kind: only this worker calls it, others observe it. Trello's webhooks need an
// address Trello can reach, so the worker asks, while something observes.
export const cardChanged = defineFunction({
  description:
    "Called by trello once per thing that happens to a card on an open board the account is a member of. Observe it and filter on input.kind, input.board_id, input.list_id and input.account. Only trello calls it. Read it with `trello::cards::get` { id: card_id, account }.",
  id: "trello::on-card-changed",
  input: CardChanged,
  output: CardChanged,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("trello");
