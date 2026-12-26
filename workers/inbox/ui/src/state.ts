// The page reads the saved queue, including outcomes, and re-reads when either local or stock
// waiting state changes. Draft answers stay local to this console page until the person submits.
import * as Atom from "effect/reactivity/Atom";
import { action, noAnswer, query } from "iii-effect-ui";

import { InboxError, answer, list, notices } from "../../src/contracts.ts";
import type { Reply } from "../../src/contracts.ts";

export const queue = query(
  list,
  { scope: "all", includeClosed: true },
  [
    "inbox::on-raised",
    "inbox::on-settled",
    "inbox::refresh",
    // Calls from outside chats: only the gate knows them, and it tells nobody.
    "inbox::sweep",
    answer,
  ],
  {
    unavailable: (failure) =>
      noAnswer(failure) ||
      (failure instanceof InboxError && failure.reason === "unavailable"),
  }
);

/** What was told and is not over. It names accounts, so it is not kept for the next visit. */
export const standing = query(notices, {}, ["inbox::refresh", "inbox::sweep"], {
  remember: false,
});

/** The answer draft for each item. It is sent only after the person submits that item. */
export const drafts = Atom.make<Record<string, readonly Reply[]>>({});

/** Show closed and expired outcomes instead of the items that still need an answer. */
export const showHistory = Atom.make(false);

/** A separate request state per item keeps one answer's wait or error on its own row. */
export const answerItem = Atom.family((_id: string) =>
  // History unmounts the form. Keep its pending call in this page's registry.
  action(answer).pipe(Atom.keepAlive)
);
