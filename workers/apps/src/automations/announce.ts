// Telling the page that an automation or its last run is no longer as it shows it.
import { Effect } from "effect";
import { isObserved, raise, saidOnce } from "iii-effect";

import { changed } from "../contracts.ts";
import { Store } from "./store.ts";

/** The page reads the apps again. It is only its news: what happened stands whether or not this got out. */
export const announce = Effect.gen(function* announceChange() {
  if (yield* isObserved(changed)) {
    const all = yield* (yield* Store).automations;
    yield* raise(changed, { apps: all.length });
  }
}).pipe(saidOnce("telling the page that an automation changed"));
