// Follow one card until it is marked complete or no longer visible.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { account } from "./fields.ts";

export const CardState = Schema.Struct({
  account: Schema.String,
  card_id: Id,
  state: Schema.Literals(["open", "done", "gone"]).annotate({
    description:
      "Done means marked complete. Gone means Trello no longer shows the card to this account.",
  }),
});

export const WatchedCard = Schema.Struct({
  account,
  card_id: Id.annotate({ description: "The card's id or short link." }),
});

const watch = defineWatch({
  called: "a Trello card",
  doneWhen: "marked complete or gone",
  kinds: "done or gone",
  prefix: "trello::cards",
  readWith: "trello::cards::get",
  snapshot: CardState,
  takesOnly,
  thing: WatchedCard,
});

export const cardWatch = {
  ...watch,
  onEvent: { ...watch.onEvent, title: "A Trello card watch ended" },
  unwatch: { ...watch.unwatch, title: "Stop watching a Trello card" },
  watch: { ...watch.watch, title: "Watch a Trello card until it is done" },
  watchLook: { ...watch.watchLook, title: "Check watched Trello cards" },
  watchStatus: { ...watch.watchStatus, title: "Check a Trello card watch" },
};

export const {
  onEvent: cardEvent,
  unwatch: unwatchCard,
  watch: watchCard,
  watchLook: lookAtCards,
  watchStatus: cardWatchStatus,
} = cardWatch;
