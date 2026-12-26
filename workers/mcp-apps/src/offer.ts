// What one app's address offers, decided from the engine's listing of that app's functions alone.
// Nothing of another app is ever in it, so a view (which MCP hosts let call only the server that
// showed it) can reach only its own app.
import { Option, Predicate, Schema } from "effect";
import { VISIBILITIES, viewReaderId } from "iii-effect";
import type { Visibility } from "iii-effect";

import type { ListedFunction } from "./engine.ts";

/** A function the address offers as a tool. */
export interface Offered {
  readonly id: string;
  /** The tool's name: the id with `::` written `__`. */
  readonly name: string;
  readonly description: string;
  /** Who may call it as MCP hosts are told: `model`, `app` (the app's views), or both. */
  readonly visibility: readonly Visibility[];
  readonly readOnly: boolean;
  /** The view shown with its result, and the function that hands the view out. */
  readonly view: { readonly uri: string; readonly reader: string } | undefined;
  /** Its output is an MCP tool result already (an MCP server's tool): passed on as it is. */
  readonly toolResult: boolean;
  /** What a person calls it: the function's `title`, or an MCP server's own for its tool. */
  readonly title?: string | undefined;
  /** An MCP server's own annotations for the tool, passed on as the server gave them. */
  readonly annotations?: Readonly<Record<string, unknown>> | undefined;
}

export interface Offer {
  /** By tool name. */
  readonly tools: ReadonlyMap<string, Offered>;
  /** Functions with a view or a visibility that the address leaves out, and why. */
  readonly left: readonly string[];
}

// Model APIs allow tool names of [A-Za-z0-9_-], 64 at most; MCP hosts add their own prefix.
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/u;

// The view part of an app's `ui://` address: one file name, no `/` and no `..` to climb out.
const VIEW_FILE = /^[A-Za-z0-9][A-Za-z0-9_-]*\.html$/u;

/** A JSON object, not an array. */
export const isRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A function's tool name: its id with `::` written `__`, as `iiiView()` writes it too. */
export const toolName = (id: string) => id.replaceAll("::", "__");

const visibilityOf = (
  ui: Readonly<Record<string, unknown>>
): readonly Visibility[] | undefined => {
  const { visibility } = ui;
  if (!Array.isArray(visibility) || visibility.length === 0) {
    return VISIBILITIES;
  }
  const named = new Set<unknown>(visibility);
  const strange = [...named].some(
    (who) => !VISIBILITIES.some((known) => known === who)
  );
  return strange ? undefined : VISIBILITIES.filter((who) => named.has(who));
};

/** A metadata field that is text; none otherwise. */
const decodeText = Schema.decodeUnknownOption(Schema.String);

/**
 * The `on_behalf` marks of a function that runs only on a person's approval of exactly that call,
 * asked for in approval-gate, which keeps a receipt for it (`administers` never runs for an agent at all). The
 * door cannot ask a person, so it never offers one.
 */
export const RECEIPT_MARKS: ReadonlySet<string> = new Set([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
  "administers",
]);

/** Whether a listed function carries one of those marks. */
const needsReceipt = (entry: ListedFunction) =>
  Option.match(decodeText(entry.metadata?.on_behalf), {
    onNone: () => false,
    onSome: (mark) => RECEIPT_MARKS.has(mark),
  });

/**
 * Why a function with `ui` is never a tool here, whatever its `visibility`: every call through
 * the door is an agent's (a view's call reaches it as the model's would), so a function only its
 * worker and console page may call, one whose answer is a credential, one that needs a person's
 * approval of the call, and plumbing stay out. A view's reader is internal too; `resources/read`
 * calls it, never `tools/call`.
 */
export const neverOffered = (entry: ListedFunction): string | undefined => {
  const metadata = entry.metadata ?? {};
  if (metadata.callers === "app") {
    return 'callers: "app", only its worker and its console page call it';
  }
  if (metadata.returns_credential !== undefined) {
    return "its answer carries a credential (returns_credential)";
  }
  if (needsReceipt(entry)) {
    return "its on_behalf mark needs a person's approval of each call, which no call through this door carries";
  }
  if (entry.private === true) {
    return "private";
  }
  const { internal: plumbing } = metadata;
  if (plumbing === true) {
    return "internal";
  }
  return undefined;
};

/**
 * Whether `reader` may hand out `app`'s views for `resources/read`: exactly the app's own
 * `<app>::ui-read`, in its listing, internal as `serve` registers it, and none of the marks that
 * keep a function from the door.
 */
const readerAllowed = (
  app: string,
  reader: string,
  byId: ReadonlyMap<string, ListedFunction>
): boolean => {
  const entry = byId.get(reader);
  if (
    reader !== viewReaderId(app) ||
    entry === undefined ||
    entry.private === true
  ) {
    return false;
  }
  const metadata = entry.metadata ?? {};
  const { internal: plumbing } = metadata;
  return (
    plumbing === true &&
    metadata.callers !== "app" &&
    metadata.returns_credential === undefined &&
    !needsReceipt(entry)
  );
};

/**
 * A view-only function that says nothing of its callers is a worker built before `callers`
 * reached the metadata (or not on iii-effect): its page-only functions look exactly so, and such
 * a build still lets the door in. Every build since says (check:worker). Only an app's own
 * functions are judged so: an MCP server's tools through mcp-client never carry callers.
 */
const tooOldToSay = (
  declared: readonly Visibility[] | undefined,
  saysCallers: boolean
): string | undefined =>
  declared?.length === 1 && declared[0] === "app" && !saysCallers
    ? 'visibility ["app"] without callers in its metadata: a build too old to say whether it is page-only'
    : undefined;

/**
 * The view of a tool: its address must be this app's own, read by the app's own internal
 * `<app>::ui-read`. Nothing when it names no view; why not, as text, when it names one that is
 * not so.
 */
const viewOf = (
  app: string,
  uri: string | undefined,
  reader: string | undefined,
  byId: ReadonlyMap<string, ListedFunction>
): Offered["view"] | string => {
  if (uri === undefined) {
    return undefined;
  }
  return uri.startsWith(`ui://${app}/`) &&
    VIEW_FILE.test(uri.slice(`ui://${app}/`.length)) &&
    reader !== undefined &&
    readerAllowed(app, reader, byId)
    ? { reader, uri }
    : `its view ${uri} is not ui://${app}/<name>.html read by ${viewReaderId(app)}, internal and none of page-only, credential-returning, private or needing a person's approval; offered without it`;
};

/**
 * The tools of `app`, from `functions`, its functions as the engine lists them (internal ones
 * included, so its view reader is known). A function is offered when its metadata has `ui`, and
 * it is neither `callers: "app"`, `returns_credential`, a receipt `on_behalf`, private nor
 * internal. A view may call
 * only the read-only and the view-only ones (decided 7 December 2026, until rules decide per
 * call): any other function open to both is offered to the model alone, which MCP hosts that
 * follow the standard then refuse to a view.
 */
export const offerOf = (
  app: string,
  functions: readonly ListedFunction[]
): Offer => {
  const byId = new Map(functions.map((entry) => [entry.function_id, entry]));
  const tools = new Map<string, Offered>();
  const left: string[] = [];
  for (const entry of functions) {
    const metadata = entry.metadata ?? {};
    const { ui } = metadata;
    if (!isRecord(ui)) {
      continue;
    }
    const id = entry.function_id;
    const declared = visibilityOf(ui);
    const never =
      tooOldToSay(declared, metadata.callers !== undefined) ??
      neverOffered(entry);
    if (never !== undefined) {
      left.push(`${id}: never offered, ${never}`);
      continue;
    }
    const name = toolName(id);
    const taken = tools.get(name);
    if (!TOOL_NAME.test(name)) {
      left.push(
        `${id}: its tool name ${name} is not [A-Za-z0-9_-], 64 at most`
      );
    } else if (name.replaceAll("__", "::") !== id) {
      // An id with "__" or "_" beside "::" would read back as another id.
      left.push(`${id}: its tool name ${name} does not read back as its id`);
    } else if (taken !== undefined) {
      left.push(`${id}: same tool name as ${taken.id}`);
    } else if (declared === undefined) {
      left.push(
        `${id}: its ui.visibility names something but "model" and "app"`
      );
    } else {
      const readOnly = metadata.read_only === true;
      const visibility =
        !readOnly && declared.includes("model") && declared.includes("app")
          ? (["model"] as const)
          : declared;
      const view = viewOf(
        app,
        Option.getOrUndefined(decodeText(ui.resourceUri)),
        Option.getOrUndefined(decodeText(metadata.ui_read)),
        byId
      );
      if (Predicate.isString(view)) {
        left.push(`${id}: ${view}`);
      }
      tools.set(name, {
        description: entry.description ?? id,
        id,
        name,
        readOnly,
        title: Option.getOrUndefined(decodeText(metadata.title)),
        toolResult: false,
        view: Predicate.isString(view) ? undefined : view,
        visibility,
      });
    }
  }
  return { left, tools };
};

/** The address's views, each once, by `ui://` address. */
export const viewsOf = (offer: Offer): ReadonlyMap<string, string> =>
  new Map(
    [...offer.tools.values()].flatMap((tool) =>
      tool.view === undefined
        ? []
        : [[tool.view.uri, tool.view.reader] as const]
    )
  );
