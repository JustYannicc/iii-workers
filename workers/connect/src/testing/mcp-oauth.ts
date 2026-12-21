import { createHash } from "node:crypto";

import type { McpEntry } from "../callees.ts";
import type { McpClientWorld, StandInServer } from "./mcp-client.ts";

/** config.rs fingerprints the approved keys in sorted order, excluding transport type and name. */
export const fingerprintOf = ({ auth, url }: typeof McpEntry.Type) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        auth: {
          client_metadata_url: auth.client_metadata_url,
          scopes: auth.scopes,
          type: auth.type,
        },
        url,
      })
    )
    .digest("hex");

export const stale = (
  world: McpClientWorld,
  name: string,
  server: StandInServer
) => {
  const template = world.templates?.find(({ prefix }) =>
    name.startsWith(prefix)
  );
  return (
    template !== undefined &&
    fingerprintOf(template.entry) !== server.fingerprint
  );
};

export const loginUrl = (
  world: McpClientWorld,
  name: string,
  server: StandInServer
) => {
  const { auth, url } = server.entry;
  // The OAuth library adds offline_access when advertised. The manager must refuse that
  // change before registration unless the operator explicitly allowed it.
  if (
    stale(world, name, server) ||
    (auth.scopes !== undefined &&
      world.advertisedScopes?.includes("offline_access") === true &&
      !auth.scopes.includes("offline_access"))
  ) {
    return;
  }
  const origin = world.authorizeOrigin ?? new URL(url).origin;
  const address = new URL("/authorize", origin);
  address.searchParams.set("server", name);
  if (auth.scopes !== undefined) {
    address.searchParams.set("scope", auth.scopes.join(" "));
  }
  if (auth.client_metadata_url !== undefined) {
    address.searchParams.set("client_id", auth.client_metadata_url);
  }
  return world.authorizeUrl ?? address.href;
};
