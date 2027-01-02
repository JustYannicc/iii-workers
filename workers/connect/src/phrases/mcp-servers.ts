import type { Phrases } from "../said-spec.ts";

export const mcpServersPhrases = {
  "mcp-servers.address_invalid": "Enter the full web address of the server.",
  "mcp-servers.not_https":
    "Use an address that starts with https:// and includes the server name.",
  "mcp-servers.private_address":
    "Choose a server on the public internet. This address can reach a private network.",
  "mcp-servers.key_in_address":
    "Use the server's address without a username, password or key.",
  "mcp-servers.known_service":
    "This service already has a place on Connections. Use Connect there to add an account.",
  "mcp-servers.already_there":
    "This server is already on Connections. Open its row to continue.",
  "mcp-servers.name_taken":
    "The name for this address belongs to another server. Choose a different address.",
  "mcp-servers.guard_missing":
    "Can't check the rules for agents right now. Try again later.",
  "mcp-servers.guard_refused":
    "Couldn't make agents ask before using this server. Check the rules for agents.",
  "mcp-servers.cant_check":
    "Couldn't check the server right now. Try again later.",
  "mcp-servers.changed":
    "Something changed since you opened this. Refresh Connections and check the address again.",
  "mcp-servers.not_added":
    "Couldn't finish adding the server. The changes were undone. Try again.",
  "mcp-servers.incomplete":
    "Some changes may still be there. Open the server on Connections to finish or remove it.",
  "mcp-servers.not_yet": "Adding servers isn't switched on here.",
  "mcp-servers.declined": "You declined the sign-in.",
  "mcp-servers.unconfirmed":
    "Couldn't confirm the sign-in. Check the server on Connections.",
} as const satisfies Phrases<"mcp-servers">;
