// Views: one HTML file in a worker's `views/` folder, named on a function's contract, offered to
// MCP hosts as an MCP App. The contract's declaration becomes function metadata the engine keeps
// (`ui`, `ui_read`, `read_only`), and `<worker>::ui-read` hands out the HTML.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Context, Effect, Layer, Schema } from "effect";

import { defineFunction } from "./contract.ts";
import type { FunctionSpec } from "./contract.ts";
import { installViewClient } from "./view-client.ts";
import { VISIBILITIES, ViewMeta, viewReaderId, viewUri } from "./view-spec.ts";
import type { ViewOptions } from "./view-spec.ts";

/** A worker's view, as `<worker>::ui-read` answers it. */
export const ViewResource = Schema.Struct({
  _meta: Schema.optionalKey(Schema.Struct({ ui: ViewMeta })),
  mimeType: Schema.String,
  text: Schema.String.annotate({ description: "The view's HTML document" }),
  uri: Schema.String,
});

/** The view asked for is not one of this worker's. */
export class NoSuchView extends Schema.TaggedError<NoSuchView>()("NoSuchView", {
  uri: Schema.String,
}) {
  override get message() {
    return `no view at ${this.uri}`;
  }
}

/** The contract of `<worker>::ui-read`, for a door or a page that shows the worker's views. */
export const viewReader = (worker: string) =>
  defineFunction({
    description: `Hands out the HTML of ${worker}'s views by their ui:// address.`,
    error: NoSuchView,
    id: viewReaderId(worker),
    input: Schema.Struct({
      uri: Schema.String.annotate({ description: "The view's ui:// address" }),
    }),
    output: ViewResource,
  });

/**
 * The metadata a contract's view, visibility and read-only mark become on the engine, for the
 * worker `worker`; `undefined` for a contract with none of them.
 */
export const viewMetadata = (
  spec: FunctionSpec<unknown, unknown, unknown>,
  worker: string
): Record<string, unknown> | undefined => {
  let ui: Record<string, unknown> | undefined;
  if (spec.view !== undefined) {
    ui = {
      resourceUri: viewUri(worker, spec.view.name),
      visibility: spec.visibility ?? VISIBILITIES,
    };
  } else if (spec.visibility !== undefined) {
    ui = { visibility: spec.visibility };
  }
  const metadata = {
    ...(ui === undefined ? {} : { ui }),
    ...(spec.view === undefined ? {} : { ui_read: viewReaderId(worker) }),
    ...(spec.readOnly === true ? { read_only: true } : {}),
  };
  return Object.keys(metadata).length === 0 ? undefined : metadata;
};

// `pnpm pack-worker` replaces this name with the worker's views, read from `views/` at build.
declare const __IIIEFFECT_VIEWS__: Record<string, string> | undefined;

const bundled = (): Record<string, string> | undefined =>
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- outside a bundle the name is not declared at all, and reading it would throw.
  typeof __IIIEFFECT_VIEWS__ === "undefined" ? undefined : __IIIEFFECT_VIEWS__;

/** Where a worker's views are read from: the bundle's copy, else `views/` under a folder. */
export const ViewFiles = Context.Reference<{ readonly directory: string }>(
  "iii-effect/ViewFiles",
  { defaultValue: () => ({ directory: path.join(process.cwd(), "views") }) }
);

/**
 * Read views from `directory` instead of `views/` in the folder the worker was started from: for
 * tests, or a worker started from elsewhere. A packed worker always uses the copy in its bundle.
 */
export const viewFiles = (directory: string | URL) =>
  Layer.succeed(ViewFiles, {
    directory:
      typeof directory === "string" ? directory : fileURLToPath(directory),
  });

/** The view's HTML as written, or why it cannot be read. */
export const readViewFile = (
  directory: string,
  name: string
): { readonly html: string } | { readonly missing: string } => {
  const inBundle = bundled();
  if (inBundle !== undefined) {
    const html = inBundle[name];
    return html === undefined
      ? { missing: `views/${name}.html is not in the bundle` }
      : { html };
  }
  const file = path.join(directory, `${name}.html`);
  try {
    return { html: readFileSync(file, "utf-8") };
  } catch {
    return { missing: `${file} cannot be read` };
  }
};

const CLIENT = `<script>(${installViewClient.toString()})(window);</script>`;

/**
 * The view's HTML with the helper script first in its head, so `iiiView()` exists before the
 * view's own scripts run. A document without a head gets the script at its very start.
 */
export const withViewClient = (html: string): string => {
  const head = /<head(?:\s[^>]*)?>/iu.exec(html);
  if (head === null) {
    return `${CLIENT}${html}`;
  }
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}${CLIENT}${html.slice(at)}`;
};

/** The resource fields of a view beyond its name, as `_meta.ui`; `undefined` when there are none. */
export const viewResourceMeta = (
  view: ViewOptions
): typeof ViewMeta.Type | undefined => {
  const { name: _name, ...fields } = view;
  return Object.keys(fields).length === 0 ? undefined : fields;
};

/** The views of `specs` by their `ui://` address, each name once. */
export const viewsOf = (
  specs: readonly FunctionSpec<unknown, unknown, unknown>[],
  worker: string
): Map<string, ViewOptions> => {
  const views = new Map<string, ViewOptions>();
  for (const spec of specs) {
    if (spec.view !== undefined) {
      const uri = viewUri(worker, spec.view.name);
      const before = views.get(uri);
      // Several functions may share a view; its resource fields must then agree.
      if (
        before !== undefined &&
        JSON.stringify(before) !== JSON.stringify(spec.view)
      ) {
        throw new Error(
          `${spec.id} declares view "${spec.view.name}" with other fields than another function does; declare them once, the same everywhere`
        );
      }
      views.set(uri, spec.view);
    }
  }
  return views;
};

/** Fail at start when a declared view's file cannot be read. */
export const checkViewFiles = (views: ReadonlyMap<string, ViewOptions>) =>
  Effect.gen(function* checkViews() {
    const { directory } = yield* ViewFiles;
    const missing = [...views.values()].flatMap((view) => {
      const read = readViewFile(directory, view.name);
      return "missing" in read ? [read.missing] : [];
    });
    if (missing.length > 0) {
      yield* Effect.die(
        new Error(
          `views declared on this worker's functions: ${missing.join("; ")}`
        )
      );
    }
  });
