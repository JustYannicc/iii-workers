// Dropout's site, registered with web-sessions. Where a person wants a certain viewer profile, the
// sign-in's tab must stay open until they have chosen it, so then only their button ends it.
import { Effect, Layer, Stream } from "effect";
import { defineSite } from "web-sessions/site";

import { settings } from "./settings.ts";
import { dropout } from "./site.ts";

export const byHand = defineSite({ ...dropout.site, ends_by_hand: true });

/** Registers it as the settings say, and again whenever a person changes them. */
export const registered = settings.changes.pipe(
  Stream.map(({ profiles }) => Object.keys(profiles).length > 0),
  Stream.changes,
  Stream.switchMap((chosen) =>
    Stream.fromEffect(
      Layer.launch(chosen ? byHand.registered : dropout.registered)
    )
  ),
  Stream.runDrain,
  Effect.forkScoped,
  Layer.effectDiscard
);
