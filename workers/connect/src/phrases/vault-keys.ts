// What vault-keys.ts says, by phrase id. No phrase names an item: only the service it was asked for.
import type { Phrases } from "../said-spec.ts";

export const vaultKeysPhrases = {
  "vault-keys.unreachable":
    "The password vault could not be read just now. Try again in a moment; if it stays so, the 1Password row on the Connections page says why.",
  "vault-keys.off":
    "Finding keys in the vault by name is off. The person turns it on in the 1Password app's settings, or pastes the key on the Connections page.",
  "vault-keys.not-found":
    "No key in the vault this server can open has exactly this name. Look for it with connect::vault-keys::find. It may be in another vault, which only the person can open: they can paste the key on the Connections page, or put the item in the vault this server opens.",
  "vault-keys.ambiguous":
    "More than one key in the vault has this name. The person has to rename one of them in the vault.",
  "vault-keys.empty":
    "The item with this name holds no key in the field a key is kept in.",
  "vault-keys.not-for-service":
    "This item does not say it is for {{service}}, so its key is not sent there. The person can add {{service}}'s website to the item in the vault, or paste the key on the Connections page.",
  "vault-keys.takes-no-key":
    "{{service}} is not connected with a key kept in a vault. The person connects it on the Connections page.",
  "vault-keys.on-the-page":
    "{{service}}'s key also goes to another part of this server, which only the person decides. They paste it on the Connections page.",
} as const satisfies Phrases<"vault-keys">;
