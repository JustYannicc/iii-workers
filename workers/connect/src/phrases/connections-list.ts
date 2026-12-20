import type { Phrases } from "../said-spec.ts";

export const connectionsListPhrases = {
  "connections-list.ok": "Your 1Password vault is available.",
  "connections-list.auth_failed":
    "1Password refused the service account token.",
  "connections-list.permission_denied":
    "The service account cannot access the selected vault.",
  "connections-list.token_file_exposed":
    "Check the token file permissions on the server.",
  "connections-list.token_missing":
    "Set up the service account token on the server.",
  "connections-list.vault_not_set": "Choose a vault in settings.",
  "connections-list.vault_ambiguous":
    "More than one vault matches. Use the vault ID in settings.",
  "connections-list.vault_not_found": "Check the vault name or ID in settings.",
  "connections-list.rate_limited":
    "1Password is limiting requests. Try again later.",
  "connections-list.unreachable": "1Password could not be reached.",
  "connections-list.unavailable": "Could not check 1Password. Try again later.",
} as const satisfies Phrases<"connections-list">;
