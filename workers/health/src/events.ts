// health::on-changed: health calls it after every write that changed something; others observe it.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { changed, sourceChanged } from "./contracts.ts";

export const changedLive = implement(changed, (input) => Effect.succeed(input));

export const sourceChangedLive = implement(sourceChanged, (input) =>
  Effect.succeed(input)
);
