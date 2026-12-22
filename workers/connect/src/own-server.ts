import type { KeeperReason } from "./contracts.ts";

/** Marks a 1Password status whose fault is on the person's own server, not at 1Password. */
export const downOnOwnServer = (
  reason: typeof KeeperReason.Type | undefined
): { readonly down?: "own_server" } =>
  reason === "connect_server_unreachable" ? { down: "own_server" } : {};
