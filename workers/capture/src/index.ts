import "iii-effect/private";
import { Effect, Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { cleanupWorker } from "./cleanup-worker.ts";
import {
  getLive,
  keepLive,
  listLive,
  putLive,
  savedLive,
  searchLive,
  statusLive,
  transcriptionMovedLive,
} from "./handlers.ts";
import { keyCommand } from "./key-command.ts";
import { deviceListener } from "./listener.ts";
import { responseStore } from "./response-store.ts";
import { admission, settings } from "./settings.ts";
import { StoreBucket } from "./store.ts";
import { titleWorker } from "./title-worker.ts";
import { transcribeLive, transcriptionWorker } from "./transcription.ts";

const worker = layer({
  connections: manifest.connections,
  description: "Keep original text and voice captures for later processing.",
  name: manifest.name,
  version: manifest.version,
});
const [command, ...args] = process.argv.slice(2);
if (command === "keys") {
  // A person in a terminal, beside the running worker: nothing here connects to the engine.
  process.exitCode = await Effect.runPromise(
    keyCommand(process.env, args, {
      isTerminal: process.stdout.isTTY,
      say: (text) => {
        process.stdout.write(text);
      },
    })
  );
} else {
  runMain(
    Layer.mergeAll(
      serve(
        getLive,
        keepLive,
        listLive,
        putLive,
        savedLive,
        searchLive,
        statusLive,
        transcribeLive,
        transcriptionMovedLive
      ),
      consolePage(new URL("../ui/dist/", import.meta.url), {
        modules: ["page-body.js"],
      }),
      deviceListener
    ).pipe(
      Layer.provide(transcriptionWorker),
      Layer.provide(titleWorker),
      Layer.provide(cleanupWorker),
      Layer.provide(admission),
      Layer.provide(settings.layer),
      Layer.provide(
        Layer.succeed(StoreBucket, process.env.CAPTURE_BUCKET ?? "files")
      ),
      Layer.provide(worker),
      Layer.provide(responseStore)
    )
  );
}
