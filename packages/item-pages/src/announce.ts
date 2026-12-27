// Telling the pages what changed: `<worker>::items::on-change`, the same way for every worker.
import { createHash } from "node:crypto";

import { Clock, Effect } from "effect";
import { raise, sayingChanges } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { isAbout } from "./change.ts";
import type { ItemsChanged } from "./change.ts";
import { deskOf } from "./desk.ts";

export type Change = Pick<ItemsChanged, "by" | "items" | "places">;
export type ChangeEvent = FunctionSpec<ItemsChanged, ItemsChanged, unknown>;

/**
 * Tells the pages, and leaves what they were given before as it is. When it can't be told the engine is
 * away, for the pages too: they read once when it is back.
 */
export const tellPages = (event: ChangeEvent, { by, items, places }: Change) =>
  Effect.gen(function* raiseIt() {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    const event_id = createHash("sha256")
      .update(JSON.stringify([at, by, items, places]))
      .digest("hex")
      .slice(0, 24);
    yield* raise(event, { at, by, event_id, items, places });
  }).pipe(
    sayingChanges("Telling pages of a change", { say: "kind" }),
    Effect.ignore
  );

/**
 * Tells the pages of a change that was seen elsewhere than in their own answers. What they were given of
 * these items is old from here on: the next answer is where comparing goes on from (open.ts), so that a
 * page that reads again because of this is not told of the same change once more.
 */
export const announce = (event: ChangeEvent, change: Change) =>
  Effect.gen(function* tellAndForget() {
    const { open } = yield* deskOf;
    for (const [id, { given }] of open) {
      if (isAbout(id, change)) {
        for (const [account, last] of given) {
          given.set(account, {
            ...last,
            said: undefined,
            showsUnsettled: false,
          });
        }
      }
    }
    yield* tellPages(event, change);
  });
