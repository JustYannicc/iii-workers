import type { Phrases } from "../said-spec.ts";

export const connectionsListPhrases = {
  "connections-list.typesafe.working": "TypeSafe returned its list of models.",
  "connections-list.typesafe.needs_attention":
    "Set the API key in TypeSafe's settings.",
  "connections-list.typesafe.cant_check":
    "Could not check TypeSafe. Try again later.",
  "connections-list.ok": "Your 1Password vault is available.",
  "connections-list.auth_failed":
    "1Password refused access. Check its access on the server.",
  "connections-list.permission_denied":
    "The server cannot access the selected vault.",
  "connections-list.token_file_exposed":
    "Restrict access to the 1Password access file on the server.",
  "connections-list.token_missing": "Set up 1Password access on the server.",
  "connections-list.vault_not_set": "Choose a vault in settings.",
  "connections-list.vault_ambiguous":
    "More than one vault matches. Use the vault ID in settings.",
  "connections-list.vault_not_found": "Check the vault name or ID in settings.",
  "connections-list.rate_limited":
    "1Password is limiting requests. Try again later.",
  "connections-list.unreachable": "Could not reach 1Password. Try again later.",
  "connections-list.connect_server_address_invalid":
    "The address set for 1Password can't be used. Check it on the server.",
  "connections-list.connect_server_unreachable":
    "The server's own 1Password service isn't answering. Check that it is running.",
  "connections-list.unavailable": "Could not check 1Password. Try again later.",
} as const satisfies Phrases<"connections-list">;
