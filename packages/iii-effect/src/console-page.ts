// A worker's page and its settings form in iii's console. The page is served the way iii's stock
// workers serve theirs: the files `ui/build.mjs` writes to ui/dist are offered with one
// `ade::ui::asset` observer each, and the console fetches each through `<worker>::ui-content`. A
// console that is not running, or an older one without injectable pages, leaves the worker as it
// is: the page is simply not there.
import { readFile } from "node:fs/promises";

import { Effect, Layer, Schema, Stream } from "effect";
import { logoOf } from "service-logos";

import { observe } from "./call.ts";
import { defineFunction } from "./contract.ts";
import { settingsContentId, uiContentId } from "./ids.ts";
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

/** The contract of `<worker>::ui-content`. */
const contentContract = (worker: string, id: string) =>
  defineFunction({
    description: `Serves one of ${worker}'s console assets. Called by the console through its ade::ui::asset observers.`,
    error: UiAssetMissing,
    guard: {
      unguarded:
        "It hands out the worker's built page files, public by design; a page that needed the rules to load would fail while they are away.",
    },
    id,
    input: Schema.Struct({ path: Schema.String }),
    // Only the console calls it, so listings leave it out.
    internal: true,
    output: Schema.Struct({
      content: Schema.String,
      content_type: Schema.String,
    }),
    readOnly: true,
  });

export const uiContent = (worker: string) =>
  contentContract(worker, uiContentId(worker));

export const settingsContent = (worker: string) =>
  contentContract(worker, settingsContentId(worker));

declare global {
  interface ImportMeta {
    /** Filled in by pack-worker. Development builds the same module on demand. */
    readonly settingsScript?: string;
  }
}

const developmentForm = async () => {
  const source = await import("../../../scripts/settings-asset.ts");
  return await source.settingsAsset();
};

const formSource = async (worker: string, form?: URL) => {
  if (form) {
    return await readFile(form, "utf-8");
  }
  const script = await (import.meta.settingsScript ?? developmentForm());
  // The worker's own mark and no other: the catalogue is four fifths of the form's size.
  const own = JSON.stringify({ logo: logoOf(worker) });
  return `${script}\nexport default host => registerSettings(host, ${JSON.stringify(worker)}, ${own});`;
};

/** What a console answers to a kind of asset it does not know. */
const UNKNOWN_KIND = "INVALID_ARGS";

/**
 * Offer the settings form as kind `form`, which the console downloads when somebody opens these
 * settings. A console from before that kind refuses it and gets the same file as a `script`, which
 * it downloads when it opens. Once that console is gone the form is offered again, so the next one
 * to come up is asked afresh, whichever version it is.
 */
const offerSettings = (path: string, target: string) =>
  Effect.gen(function* offerForever() {
    const worker = yield* IIIWorker;
    const offered = (kind: "form" | "script") =>
      worker.observerStates(
        { args: { kind, path }, function_id: "ade::ui::asset" },
        target
      );
    const untilItLeaves = offered("script").pipe(
      Stream.dropWhile((state) => state !== "active"),
      Stream.takeWhile((state) => state === "active"),
      Stream.runDrain
    );
    return yield* offered("form").pipe(
      Stream.runDrain,
      Effect.catchIf(
        (failed) => failed.code === UNKNOWN_KIND,
        () => untilItLeaves
      ),
      Effect.forever
    );
  });

export const settingsForm = (worker: string, form?: URL) => {
  const path = `${worker}/settings.js`;
  const contract = settingsContent(worker);
  const content = implement(contract, (input) =>
    input.path === path
      ? Effect.tryPromise({
          try: async () => ({
            content: await formSource(worker, form),
            content_type: "text/javascript",
          }),
          catch: () => new UiAssetMissing({ path }),
        })
      : Effect.fail(new UiAssetMissing({ path: input.path }))
  );
  return Effect.gen(function* offerForm() {
    yield* Layer.build(serve(content));
    const { reconnects } = yield* IIIWorker;
    // Offering again at once could repeat the same failure without end, so it waits for this.
    const engineIsBack = Stream.concat(reconnects, Stream.never).pipe(
      Stream.take(1),
      Stream.runDrain
    );
    yield* offerSettings(path, contract.id).pipe(
      Effect.catchCause(() =>
        Effect.logWarning(`The console did not load ${path}`).pipe(
          Effect.andThen(engineIsBack)
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );
  });
};

/**
 * Serve the worker's console page from `dist`, the folder ui/build.mjs writes (pass
 * `new URL("../ui/dist/", import.meta.url)` from src/index.ts; pnpm pack-worker keeps it beside the
 * bundle). The worker's name is the first segment of each asset's path.
 *
 * The console downloads the page on every visit, whichever page a person opens. `modules` names
 * further files of `dist` it only downloads when the page asks for one: code a single view needs,
 * built by an entry point of its own and loaded there with
 * `host.importModule("<worker>/<file>")`.
 *
 * `namespace` is where the console is, when it is not in the worker's own namespace. The page's
 * calls then have to name the worker's. `script` is another entry point of `dist` to offer in
 * place of `page.js`, for a page that does.
 */
export const consolePage = (
  dist: URL,
  {
    modules = [],
    namespace,
    script = "page.js",
  }: {
    readonly modules?: readonly `${string}.js`[];
    readonly namespace?: string;
    readonly script?: `${string}.js`;
  } = {}
) =>
  Layer.unwrap(
    Effect.gen(function* consolePageLayer() {
      const worker = yield* IIIWorker;
      // Modules first: the console serves files in the order they are offered, and the page's
      // script may ask for one as soon as it runs.
      const assets = [
        ...modules.map((file) => ({
          contentType: "text/javascript",
          file,
          kind: "module",
        })),
        { contentType: "text/javascript", file: script, kind: "script" },
        { contentType: "text/css", file: "styles.css", kind: "style" },
      ].map((file) => ({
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
          (asset) => {
            const source = {
              args: { kind: asset.kind, path: asset.path },
              function_id: "ade::ui::asset",
            };
            return observe(
              namespace === undefined ? source : { ...source, namespace },
              contract
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  `the console page asset ${asset.path} was not offered`,
                  cause
                )
              )
            );
          },
          { discard: true }
        )
      );
      return Layer.mergeAll(content, offered);
    })
  );
