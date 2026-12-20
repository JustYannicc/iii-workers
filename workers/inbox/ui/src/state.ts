// The page reads the saved queue, including outcomes, and re-reads when either local or stock
// waiting state changes. Draft answers stay local to this console page until the person submits.
import * as Atom from "effect/reactivity/Atom";
import { action, query } from "iii-effect-ui";

import { answer, list } from "../../src/contracts.ts";
import type { Reply } from "../../src/contracts.ts";

export const queue = query(list, { includeClosed: true }, [
  "inbox::on-raised",
  "inbox::on-settled",
  "inbox::refresh",
  answer,
]);

/** The answer draft for each item. It is sent only after the person submits that item. */
export const drafts = Atom.make<Record<string, readonly Reply[]>>({});

/** The item currently being answered, so a refused answer has a clear place to appear. */
export const answerTarget = Atom.make<string | null>(null);

/** Show closed and expired outcomes instead of the items that still need an answer. */
export const showHistory = Atom.make(false);

/** The one answer path offered by the page. The server decides whether the item is still open. */
export const answerItem = action(answer);
