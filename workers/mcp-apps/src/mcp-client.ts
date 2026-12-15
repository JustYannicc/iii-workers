// MCP servers reached through iii's stock mcp-client worker, offered at an address of their own:
// `/mcp/mcp::<server>`, the namespace of their functions. Only that server's functions are on
// it, so its views reach only its own tools, as on the server itself.
import { VISIBILITIES } from "iii-effect";
import type { Visibility } from "iii-effect";

import type { ListedFunction } from "./engine.ts";
import { isRecord, neverOffered } from "./offer.ts";
import type { Offer, Offered } from "./offer.ts";

const SERVER = /^mcp::(?<server>[a-z0-9][a-z0-9-]{0,23})$/u;

/** The server an address names (`mcp::<server>`), or undefined for an app's address. */
export const serverOf = (app: string) => SERVER.exec(app)?.groups?.server;

const visibilityOf = (ui: unknown): readonly Visibility[] | undefined => {
  const named =
    isRecord(ui) && Array.isArray(ui.visibility) ? ui.visibility : [];
  if (named.length === 0) {
    return VISIBILITIES;
  }
  return named.every((who) => VISIBILITIES.some((known) => known === who))
    ? VISIBILITIES.filter((who) => named.includes(who))
    : undefined;
};

/** The view reader mcp-client registers for a server with views. */
export const viewReaderOf = (server: string) => `mcp::${server}::ui::read`;

/**
 * Whether mcp-client's `mcp::<server>::ui::read` may hand out `server`'s views: listed, internal,
 * and marked by mcp-client as that server's view reader (`mcp.views`, `mcp.server`).
 */
const readerAllowed = (server: string, entry: ListedFunction | undefined) => {
  if (entry === undefined || entry.private === true) {
    return false;
  }
  const { internal: plumbing, mcp: marks } = entry.metadata ?? {};
  const mcp = isRecord(marks) ? marks : {};
  return plumbing === true && mcp.views === true && mcp.server === server;
};

/** One tool of `server` as the address offers it, or why it is left out. */
const offered = (
  server: string,
  name: string,
  entry: ListedFunction,
  byId: ReadonlyMap<string, ListedFunction>
): Offered | string => {
  const id = entry.function_id;
  const metadata = entry.metadata ?? {};
  const mcp = isRecord(metadata.mcp) ? metadata.mcp : {};
  const declared = visibilityOf(metadata.ui);
  if (declared === undefined) {
    return `${id}: its ui.visibility names something but "model" and "app"`;
  }
  const annotations = isRecord(mcp.annotations) ? mcp.annotations : {};
  const readOnly = annotations.readOnlyHint === true;
  const visibility =
    !readOnly && declared.includes("model") && declared.includes("app")
      ? (["model"] as const)
      : declared;
  const uri = isRecord(metadata.ui) ? metadata.ui.resourceUri : undefined;
  const reader = metadata.ui_read;
  // A view is the server's own: its address is the server's, read by mcp-client's reader of it.
  const own =
    typeof uri === "string" &&
    uri.startsWith("ui://") &&
    reader === viewReaderOf(server) &&
    readerAllowed(server, byId.get(reader));
  return {
    annotations,
    // mcp-client registers a tool without a description with an empty one.
    description:
      entry.description === undefined ||
      entry.description === null ||
      entry.description === ""
        ? name
        : entry.description,
    id,
    name,
    readOnly,
    title: typeof mcp.title === "string" ? mcp.title : undefined,
    toolResult: true,
    view: own ? { reader, uri } : undefined,
    visibility,
  };
};

/**
 * What `mcp::<server>` offers: every tool of the server, under its name on the server, which is
 * what the server's views call it by. Read-only and view-only tools are open to its views; any
 * other tool open to both is offered to the model alone, as at an app's address.
 */
export const offerOfServer = (
  server: string,
  functions: readonly ListedFunction[]
): Offer => {
  const prefix = `mcp::${server}::`;
  const byId = new Map(functions.map((entry) => [entry.function_id, entry]));
  const tools = new Map<string, Offered>();
  const left: string[] = [];
  for (const entry of functions) {
    const mcp = isRecord(entry.metadata?.mcp) ? entry.metadata.mcp : {};
    // Tools only: resources, prompts, instructions and the view reader are not tools.
    if (
      entry.function_id.startsWith(prefix) &&
      typeof mcp.tool === "string" &&
      mcp.server === server
    ) {
      const never = neverOffered(entry);
      const tool =
        never === undefined
          ? offered(server, mcp.tool, entry, byId)
          : `${entry.function_id}: never offered, ${never}`;
      const taken = typeof tool === "string" ? undefined : tools.get(tool.name);
      if (typeof tool === "string") {
        left.push(tool);
      } else if (taken === undefined) {
        tools.set(tool.name, tool);
        const uri = isRecord(entry.metadata?.ui)
          ? entry.metadata.ui.resourceUri
          : undefined;
        if (typeof uri === "string" && tool.view === undefined) {
          left.push(
            `${tool.id}: its view ${uri} has no reader ${viewReaderOf(server)} that mcp-client marks as ${server}'s; offered without it`
          );
        }
      } else {
        left.push(`${tool.id}: same tool name as ${taken.id}`);
      }
    }
  }
  return { left, tools };
};
