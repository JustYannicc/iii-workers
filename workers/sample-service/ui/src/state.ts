// The page's data, as Effect atoms: no React here, so tests read them directly. Each call goes
// through the worker's own contract (src/contracts.ts), its failures typed.
import { ServiceUnavailable } from "connect/service-contract";
import { noAnswer, query } from "iii-effect-ui";

import { listItems } from "../../src/contracts.ts";

/**
 * The default account's items. Nothing in iii says when they change at the service, so it reads
 * again when the person comes back to the tab, and when they ask.
 */
export const items = query(listItems, {}, [], {
  // Which failures leave the last items standing; every other one clears them.
  unavailable: (failure) =>
    noAnswer(failure) || failure instanceof ServiceUnavailable,
});
