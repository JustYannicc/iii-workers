import { Struct } from "effect";

import manifest from "../../package.json" with { type: "json" };
import { CONSOLE_NAMESPACE } from "./namespaces.ts";
import type { startup } from "./transport.ts";

type Startup =
  | { readonly page: "personal" }
  | Pick<
      Extract<ReturnType<typeof startup>, { page: "team" }>,
      "console" | "page"
    >;

interface ManagedOptions {
  readonly connections?: Omit<
    typeof manifest.connections,
    "works" | "limits_page"
  >;
  readonly pagesFrom?: string;
  readonly shutdownGrace?: number;
}

const managed = {
  // The personal subscription page and gateway::status are absent in this mode.
  connections: Struct.omit(manifest.connections, ["works", "limits_page"]),
  // Dashboard reads can be interrupted immediately. HTTP has its own grace.
  shutdownGrace: 0,
};

/** What this mode's connection to the engine has beside every gateway's. */
export const workerOptions = (config: Startup): ManagedOptions => {
  if (config.page === "personal") {
    return {};
  }
  // The console's pages are in a namespace of their own. A connection gets there when
  // gateway::console::admit lets it in, or from one of the pool's two trusted listeners.
  return config.console
    ? { ...managed, pagesFrom: CONSOLE_NAMESPACE }
    : managed;
};
