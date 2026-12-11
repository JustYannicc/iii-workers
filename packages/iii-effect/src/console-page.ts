// A worker's page in iii's console, served the way iii's stock workers serve theirs: the files
// `ui/build.mjs` writes to ui/dist are offered with one `ade::ui::asset` observer each, and the
// console fetches each through `<worker>::ui-content`. A console that is not running, or an older
// one without injectable pages, leaves the worker as it is: the page is simply not there.
import { readFile } from "node:fs/promises";

import { Effect, Layer, Schema } from "effect";

import { observe } from "./call.ts";
import { defineFunction } from "./contract.ts";
import { uiContentId } from "./ids.ts";
import { implement, serve } from "./serve.ts";
import { IIIWorker } from "./service.ts";

export class UiAssetMissing extends Schema.TaggedError<UiAssetMissing>()(
  "UiAssetMissing",
  { path: Schema.String }
) {
  override get message() {
    return `the console asset ${this.path} is not in this build of the worker`;
  }
}

/** The files buildWorkerUi writes, as the console asks for them. */
const FILES = [
  { contentType: "text/javascript", file: "page.js", kind: "script" },
  { contentType: "text/css", file: "styles.css", kind: "style" },
] as const;

/** The contract of `<worker>::ui-content`. */
export const uiContent = (worker: string) =>
  defineFunction({
    description: `Serves ${worker}'s console page to iii's console, one asset at a time. Called by the console through its ade::ui::asset observers.`,
    error: UiAssetMissing,
    guard: {
      unguarded:
        "It hands out the worker's built page files, public by design; a page that needed the rules to load would fail while they are away.",
    },
    id: uiContentId(worker),
    input: Schema.Struct({ path: Schema.String }),
    // Only the console calls it, so listings leave it out.
    internal: true,
    output: Schema.Struct({
      content: Schema.String,
      content_type: Schema.String,
    }),
    readOnly: true,
  });

/**
 * Serve the worker's console page from `dist`, the folder ui/build.mjs writes (pass
 * `new URL("../ui/dist/", import.meta.url)` from src/index.ts; pnpm pack-worker keeps it beside the
 * bundle). The worker's name is the first segment of each asset's path.
 */
export const consolePage = (dist: URL) =>
  Layer.unwrap(
    Effect.gen(function* consolePageLayer() {
      const worker = yield* IIIWorker;
      const assets = FILES.map((file) => ({
        ...file,
        path: `${worker.name}/${file.file}`,
      }));
      const contract = uiContent(worker.name);
      const content = serve(
        implement(contract, ({ path }) =>
          Effect.gen(function* readAsset() {
            const asset = assets.find((one) => one.path === path);
            if (asset === undefined) {
              return yield* new UiAssetMissing({ path });
            }
            const text = yield* Effect.tryPromise({
              catch: () => new UiAssetMissing({ path }),
              // Read on each fetch: the console fetches once per load, and ui/build.mjs --watch
              // rebuilds in place.
              try: async () =>
                await readFile(new URL(asset.file, dist), "utf-8"),
            });
            return { content: text, content_type: asset.contentType };
          })
        )
      );
      const offered = Layer.effectDiscard(
        Effect.forEach(
          assets,
          (asset) =>
            observe(
              {
                args: { kind: asset.kind, path: asset.path },
                function_id: "ade::ui::asset",
              },
              contract
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  `the console page asset ${asset.path} was not offered`,
                  cause
                )
              )
            ),
          { discard: true }
        )
      );
      return Layer.mergeAll(content, offered);
    })
  );
