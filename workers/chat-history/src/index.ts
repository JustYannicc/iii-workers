// A person's past conversations with AI assistants are as private as anything they have: the
// SDK must not copy any function's input or output into the engine's traces. Set, not
// defaulted: an environment that says otherwise does not turn capture back on.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  archiveAllLive,
  archiveLive,
  continueLive,
  deleteAllLive,
  forgetAllLive,
  forgetLive,
  moveLive,
  removeLive,
  renameLive,
  sharedLinksLive,
  shareLive,
  unarchiveLive,
  unshareLive,
} from "./actions.ts";
import { backfillLive, embedLive, followSettings } from "./embedder.ts";
import { importLive, listLive, readLive, statusLive } from "./handlers.ts";
import { indexLive } from "./host.ts";
import {
  importsLive,
  ingestAddLive,
  ingestBeginLive,
  ingestFinishLive,
  onConversationsChangedLive,
} from "./ingest.ts";
import { searchLive } from "./search.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Searches and reads your past conversations with AI assistants; each assistant is a source worker behind it.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  searchLive,
  readLive,
  listLive,
  statusLive,
  importLive,
  continueLive,
  renameLive,
  moveLive,
  archiveLive,
  unarchiveLive,
  removeLive,
  shareLive,
  unshareLive,
  sharedLinksLive,
  archiveAllLive,
  deleteAllLive,
  forgetLive,
  forgetAllLive,
  ingestBeginLive,
  ingestAddLive,
  ingestFinishLive,
  onConversationsChangedLive,
  embedLive
);

runMain(
  Layer.mergeAll(functions, followSettings).pipe(
    Layer.provide(importsLive),
    Layer.provide(backfillLive),
    Layer.provide(indexLive),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
