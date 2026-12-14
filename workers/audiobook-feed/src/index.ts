// The SDK copies every function's input and output into the engine's traces. Titles of the books
// a person owns are theirs, so they stay out.
import "iii-effect/private";
import { onPurchase } from "audible/contracts";
import { Effect, Layer, Result } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  layer,
  observe,
  runMain,
  saidOnce,
  serve,
} from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import {
  addBookLive,
  importBookLive,
  mintTokenLive,
  revokeTokenLive,
  listBooksLive,
  NEW_BOOKS_OBSERVER,
  onNewBookLive,
  removeBookLive,
  syncLive,
} from "./books.ts";
import { onNewBook, sync } from "./contracts.ts";
import { routes } from "./routes.ts";
import { settings } from "./settings.ts";
import { entries, SCOPE } from "./store.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Your audiobooks as private podcast feeds, one per book and one for the whole library, served from the engine and kept up to date.",
  name: manifest.name,
  version: manifest.version,
});

let lastSync = 0;

// Every five minutes: a sync when one is due (checkEveryMinutes), or sooner while a copy is under
// way, so a finished copy reaches the feeds within minutes.
const tick = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description:
      "Runs audiobook-feed::sync when it is due, or while a copy is under way.",
    id: "audiobook-feed::tick",
  },
  () =>
    Effect.gen(function* ticking() {
      // Only a tick the engine delivered runs a sync: its invocation names the cron observer,
      // which no caller can. A direct call (an agent's included, with a tick of its own making)
      // does nothing, since agents are denied audiobook-feed::sync itself.
      const invocation = yield* CurrentInvocation;
      if (invocation?.observer === undefined) {
        (yield* EvlogLogger).set({
          tick: { skipped: "not a tick the engine delivered" },
        });
        return;
      }
      const { checkEveryMinutes } = yield* settings.get;
      const copying = (yield* entries).some(
        (each) => each.status === "copying"
      );
      if (copying || Date.now() - lastSync >= checkEveryMinutes * 60_000) {
        lastSync = Date.now();
        yield* call(sync, {}).pipe(
          saidOnce("audiobook-feed::sync"),
          Effect.asVoid
        );
      }
    })
);

const functions = serve(
  listBooksLive,
  mintTokenLive,
  revokeTokenLive,
  addBookLive,
  removeBookLive,
  importBookLive,
  syncLive,
  onNewBookLive
);

// A book Audible says is new is copied at once, not at the next sync. The observer comes after
// the function it calls is served.
const newBooks = Layer.effectDiscard(
  observe(onPurchase, onNewBook, { id: NEW_BOOKS_OBSERVER })
).pipe(Layer.provideMerge(functions));

const store = keyValueStore({ scope: SCOPE });
const services = Layer.mergeAll(settings.layer, store);

runMain(
  Layer.mergeAll(newBooks, tick.layer, routes(services)).pipe(
    Layer.provide(services),
    Layer.provide(worker)
  )
);
