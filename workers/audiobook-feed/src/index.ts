// The SDK copies every function's input and output into the engine's traces. Titles of the books
// a person owns are theirs, so they stay out.
import "iii-effect/private";
import { onPurchase } from "audible/contracts";
import { Layer } from "effect";
import { consolePage, layer, observe, runMain, serve } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import {
  addBookLive,
  importBookLive,
  mintTokenLive,
  revokeTokenLive,
  NEW_BOOKS_OBSERVER,
  onNewBookLive,
  removeBookLive,
} from "./books.ts";
import { onNewBook } from "./contracts.ts";
import { getBookLive, listBooksLive } from "./listed.ts";
import { routes } from "./routes.ts";
import { settings } from "./settings.ts";
import { SCOPE } from "./store.ts";
import { syncLive } from "./sync.ts";
import { tick } from "./tick.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Your audiobooks as private podcast feeds, one per book and one for the whole library, served from the engine and kept up to date.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  listBooksLive,
  getBookLive,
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

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

const store = keyValueStore({ scope: SCOPE });
const services = Layer.mergeAll(settings.layer, store);

runMain(
  Layer.mergeAll(newBooks, tick.layer, routes(services), page).pipe(
    Layer.provide(services),
    Layer.provide(worker)
  )
);
