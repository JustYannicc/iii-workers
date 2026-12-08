// The gateway's page in iii's console, the way a stock worker ships one: the built files of ui/
// (ui/dist) are offered with one `ade::ui::asset` observer each, and the console fetches each
// through gateway::ui-content. The files sit beside the worker's code: ui/dist in the folder, and
// in the bundle pnpm pack-worker makes.
import { readFile } from "node:fs/promises";

import { Effect, Layer, Schema } from "effect";
import { defineFunction, implement, observe } from "iii-effect";

export class UiAssetMissing extends Schema.TaggedError<UiAssetMissing>()(
  "UiAssetMissing",
  { path: Schema.String }
) {
  override get message() {
    return `the console asset ${this.path} is not in this build of the gateway`;
  }
}

/** Each asset the page needs: the console's path for it, its kind, and its file in ui/dist. */
const ASSETS = [
  {
    contentType: "text/javascript",
    file: "page.js",
    kind: "script",
    path: "gateway/page.js",
  },
  {
    contentType: "text/css",
    file: "styles.css",
    kind: "style",
    path: "gateway/styles.css",
  },
] as const;

export const uiContent = defineFunction({
  description:
    "Serves the gateway's console page to iii's console, one asset at a time. Called by the console through its ade::ui::asset observers.",
  error: UiAssetMissing,
  id: "gateway::ui-content",
  input: Schema.Struct({ path: Schema.String }),
  internal: true,
  output: Schema.Struct({
    content: Schema.String,
    content_type: Schema.String,
  }),
  readOnly: true,
});

const assetUrl = (file: string) =>
  new URL(`../ui/dist/${file}`, import.meta.url);

export const uiContentLive = implement(uiContent, ({ path }) =>
  Effect.gen(function* serveAsset() {
    const asset = ASSETS.find((candidate) => candidate.path === path);
    if (asset === undefined) {
      return yield* new UiAssetMissing({ path });
    }
    const content = yield* Effect.tryPromise({
      catch: () => new UiAssetMissing({ path }),
      try: async () => await readFile(assetUrl(asset.file), "utf-8"),
    });
    return { content, content_type: asset.contentType };
  })
);

/**
 * One observer per asset while the worker runs. A console that is not running, or an older one
 * without injectable pages, leaves the worker as it is: the page is simply not there.
 */
export const consoleUiLayer = Layer.effectDiscard(
  Effect.forEach(
    ASSETS,
    (asset) =>
      observe(
        {
          args: { kind: asset.kind, path: asset.path },
          function_id: "ade::ui::asset",
        },
        uiContent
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
