// The signal the console page reads its list again on.
import { Effect } from "effect";
import { implement, raise } from "iii-effect";

import { onFeedsChange } from "./contracts.ts";
import type { FeedsChange } from "./own.contracts.ts";
import { note } from "./take-up.ts";

export const onFeedsChangeLive = implement(onFeedsChange, (change) =>
  Effect.as(note(change), change)
);

/** Tells the page to read again. One that hears nothing shows the change when it is opened next. */
export const said = (change: FeedsChange["change"]) =>
  raise(onFeedsChange, { change }).pipe(
    Effect.asVoid,
    Effect.catchTag("CallFailed", ({ code }) =>
      Effect.logWarning(`${onFeedsChange.id} was not raised (${code})`)
    )
  );
