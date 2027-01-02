/* oxlint-disable max-classes-per-file -- two one-line tagged errors: the one a caller gets, and the worker's own. */
// Views: one HTML file in a worker's `views/` folder, named on a function's contract, offered to
// MCP hosts as an MCP App. The contract's declaration becomes function metadata the engine keeps
// (`ui`, `ui_read`, `read_only`), and `<worker>::ui-read` hands out the HTML.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Context, Data, Effect, Layer, Schema } from "effect";

import { defineFunction, isCallerBound } from "./contract.ts";
import type { FunctionSpec } from "./contract.ts";
import { installViewClient } from "./view-client.ts";
import {
  VISIBILITIES,
  ViewDeclared,
  ViewMeta,
  viewReaderId,
  viewUri,
} from "./view-spec.ts";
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
    // Under guard(), a view that needed the rules to open would fail while they are away and be
    // held for every MCP host by the defaults for agents and unknown callers. What a view then
    // calls is guarded function by function.
    guard: {
      unguarded:
        "It hands out this worker's own view files, which are public by design; it reads no data and changes nothing.",
    },
    id: viewReaderId(worker),
    input: Schema.Struct({
      uri: Schema.String.annotate({ description: "The view's ui:// address" }),
    }),
    output: ViewResource,
  });

// The form iii's `crates/function-titles` holds its own workers to, counted in code points as there.
const TITLE = /^(?!\s)\P{Cc}{1,40}(?<![\s.])$/u;

/** A contract's title, checked here and not in `defineFunction`, which every page carries. */
const titleOf = ({
  id,
  title,
}: FunctionSpec<unknown, unknown, unknown>): string | undefined => {
  if (title !== undefined && !TITLE.test(title)) {
    throw new Error(
      `${id}: title ${JSON.stringify(title)} is not 1 to 40 characters on one plain line, without a period at the end`
    );
  }
  return title;
};

/**
 * The mark a policy goes by: read-only, or in whose name it acts. A `byNameOnly` read says why it has
 * neither, so a listing tells it from a write somebody forgot to mark. `defineFunction` refuses both
 * together; a contract put together past it still opens nothing.
 */
const opensTo = ({
  byNameOnly,
  onBehalf,
  readOnly,
}: Pick<
  FunctionSpec<unknown, unknown, unknown>,
  "byNameOnly" | "onBehalf" | "readOnly"
>) => {
  if (byNameOnly !== undefined) {
    return { by_name_only: byNameOnly };
  }
  return {
    ...(readOnly === true ? { read_only: true } : {}),
    ...(onBehalf === undefined ? {} : { on_behalf: onBehalf }),
  };
};

/**
 * The metadata a contract's title, view, visibility and marks become on the engine, for the
 * worker `worker`; `undefined` for a contract with none of them.
 */
export const viewMetadata = (
  spec: FunctionSpec<unknown, unknown, unknown>,
  worker: string
): Record<string, unknown> | undefined => {
  const { internal } = spec;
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
    ...opensTo(spec),
    ...(spec.approvalDescribe === undefined
      ? {}
      : { approval_describe: spec.approvalDescribe }),
    ...(internal === true ? { internal } : {}),
  };
  // A door reads it: `mcp-apps` never offers a `callers: "app"` function.
  const called =
    spec.callers === undefined
      ? metadata
      : { ...metadata, callers: spec.callers };
  const way =
    spec.notificationWay === undefined
      ? called
      : { ...called, notification_way: spec.notificationWay };
  const marked =
    spec.returnsCredential === undefined
      ? way
      : { ...way, returns_credential: spec.returnsCredential };
  // A backend's write names the hub function that asks the person for it, so a listing of the
  // engine's functions tells a write asked at its hub from one that skips the person.
  const approved =
    spec.approvedBy === undefined
      ? marked
      : { ...marked, approved_by: spec.approvedBy };
  // approval-gate reads it: a call it would run in its caller's place is never held.
  const bound = isCallerBound(spec)
    ? { ...approved, caller_bound: true }
    : approved;
  // A flow's declaration, so a listing shows which worker serves a flow, and its stages.
  const flowing =
    spec.flow === undefined ? bound : { ...bound, flow: spec.flow };
  // A deletion no agent can call says who does: agent-guard refuses it to agents by this, and a
  // listing tells it from one the gate has to ask about.
  const known =
    spec.calledBy === undefined
      ? flowing
      : { ...flowing, called_by: spec.calledBy };
  // iii's harness reads it: what the call opened is linked to the chat that asked.
  const opening =
    spec.createsLinkedItem === undefined
      ? known
      : { ...known, linked_items: { creates: true } };
  // What a person calls it: the iii app, the registry and `mcp-apps` show it.
  const title = titleOf(spec);
  const titled = title === undefined ? opening : { ...opening, title };
  return Object.keys(titled).length === 0 ? undefined : titled;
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

/** A declared view whose file cannot be read: the worker's fault, never its caller's. */
export class ViewUnreadable extends Data.TaggedError("ViewUnreadable")<{
  readonly message: string;
}> {}

/** The view's HTML as written: from the bundle when packed, else read from `directory`. */
export const readViewFile = (
  directory: string,
  name: string
): Effect.Effect<string, ViewUnreadable> => {
  const inBundle = bundled();
  if (inBundle !== undefined) {
    const html = inBundle[name];
    return html === undefined
      ? Effect.fail(
          new ViewUnreadable({
            message: `views/${name}.html is not in the bundle`,
          })
        )
      : Effect.succeed(html);
  }
  const file = path.join(directory, `${name}.html`);
  return Effect.tryPromise({
    catch: () => new ViewUnreadable({ message: `${file} cannot be read` }),
    try: async () => await readFile(file, "utf-8"),
  });
};

const CLIENT = `<script>(${installViewClient.toString()})(window);</script>`;

// The first `<head>` tag, skipping comments; else the doctype, after which the parser puts the
// script in the head it makes.
const HEAD = /<!--[\s\S]*?-->|<head(?:\s[^>]*)?>/giu;
const DOCTYPE = /^\s*<!doctype[^>]*>/iu;

/**
 * The view's HTML with the helper script first in its head, so `iiiView()` exists before the
 * view's own scripts run. Without a head tag, the script goes right after the doctype, or at the
 * very start of a document without one.
 */
export const withViewClient = (html: string): string => {
  const head = [...html.matchAll(HEAD)].find(
    (match) => !match[0].startsWith("<!--")
  );
  const at =
    head === undefined
      ? (DOCTYPE.exec(html)?.[0].length ?? 0)
      : head.index + head[0].length;
  return `${html.slice(0, at)}${CLIENT}${html.slice(at)}`;
};

/** The resource fields of a view beyond its name, as `_meta.ui`; `undefined` when there are none. */
export const viewResourceMeta = (
  view: ViewOptions
): typeof ViewMeta.Type | undefined => {
  const { name: _name, ...fields } = view;
  return Object.keys(fields).length === 0 ? undefined : fields;
};

const sameView = Schema.toEquivalence(ViewDeclared);

/**
 * The views of `specs` by their `ui://` address, each name once, and the functions that declare
 * a view another function declares with other fields (several may share a view; its fields must
 * then agree).
 */
export const viewsOf = (
  specs: readonly FunctionSpec<unknown, unknown, unknown>[],
  worker: string
): {
  readonly views: ReadonlyMap<string, ViewOptions>;
  readonly disagreeing: readonly string[];
} => {
  const views = new Map<string, ViewOptions>();
  const disagreeing: string[] = [];
  for (const spec of specs) {
    if (spec.view !== undefined) {
      const uri = viewUri(worker, spec.view.name);
      const before = views.get(uri);
      if (before === undefined) {
        views.set(uri, spec.view);
      } else if (!sameView(before, spec.view)) {
        disagreeing.push(
          `${spec.id} declares view "${spec.view.name}" with other fields than another function does; declare them once, the same everywhere`
        );
      }
    }
  }
  return { disagreeing, views };
};

/** Stop the worker at start when a declared view's file cannot be read. */
export const checkViewFiles = (views: ReadonlyMap<string, ViewOptions>) =>
  Effect.gen(function* checkViews() {
    const { directory } = yield* ViewFiles;
    const reads = yield* Effect.all(
      [...views.values()].map((view) =>
        Effect.flip(readViewFile(directory, view.name))
      ),
      { concurrency: "unbounded", mode: "result" }
    );
    const missing = reads.flatMap((read) =>
      read._tag === "Success" ? [read.success.message] : []
    );
    if (missing.length > 0) {
      return yield* Effect.die(
        new Error(
          `views declared on this worker's functions: ${missing.join("; ")}`
        )
      );
    }
  });
