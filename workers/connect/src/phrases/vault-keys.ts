// What vault-keys.ts and vault-copies.ts say, by phrase id. No phrase names an item: only the
// service it was asked for.
import type { Phrases } from "../said-spec.ts";

export const vaultKeysPhrases = {
  "vault-keys.unreachable":
    "The password vault did not answer just now. Try again in a minute.",
  "vault-keys.needs-setup":
    "This server cannot open the password vault: its token or its vault setting needs the person. The 1Password row on iii's Connections page says what is wrong.",
  "vault-keys.not-known":
    "The password vault's worker did not know who is asking. Just after a restart this passes: try again in a minute. If it stays, whoever runs this server has to run the two workers in one namespace.",
  "vault-keys.off":
    "Finding keys in the vault by name is off. The person turns it on in iii, in the settings of the onepassword worker, or pastes the key on the Connections page.",
  "vault-keys.not-found":
    "No key in the vault this server can open has exactly this name. Look for it with connect::vault-keys::find. Only API Credential and Password items count, never a Login. The person's other vaults cannot be looked into from here. If they have the key, they paste it once on the Connections page.",
  "vault-keys.ambiguous":
    "More than one key in the vault has this name. The person has to rename one of them in the vault.",
  "vault-keys.empty":
    "The item with this name holds no key in the field a key is kept in.",
  "vault-keys.not-a-key":
    "What the item with this name holds is no key that can be sent: it is too long or has more than one line. The person corrects the item, or pastes the key on the Connections page.",
  "vault-keys.not-for-service":
    "This item does not plainly say it is for {{service}}, so its key is not sent there. The person can add {{service}}'s website to the item, name the item what {{service}} is called, or paste the key on the Connections page.",
  "vault-keys.not-for-site":
    "This item does not name every address of {{service}} this key would go to among its websites, so its key is not sent there. The person can add the account's own address to the item, not {{service}}'s public website, or paste the key on the Connections page.",
  "vault-keys.another-key":
    "{{service}} already has an account here that this key may belong to, and only the person changes an account: on its row on the Connections page.",
  "vault-keys.takes-no-key":
    "{{service}} is not connected with a key kept in a vault. The person connects it on the Connections page.",
  "vault-keys.shared-suite":
    "It is not clear which one part of this server {{service}} belongs to, so its key is only taken from the person. They paste it on the Connections page.",
  "vault-keys.on-the-page":
    "{{service}} is set up by whoever runs this server, so its key is only taken from the person. They paste it on the Connections page.",
  "vault-keys.copies-off":
    "Copying a key from the vault for another worker is off. The person turns it on in iii, in the settings of the onepassword worker, beside finding their keys by name, which has to be on too.",
  "vault-keys.copy-not-found":
    "No key in the vault this server can open has exactly this name. Look for it with connect::vault-keys::find. Only API Credential and Password items count, never a Login. The person's other vaults cannot be looked into from here: they move the item into this one, or give the key where it is needed themselves.",
  "vault-keys.copy-no-use":
    "The worker this copy would be for is not running, or is one from before it could take a copy, so none is made. For the GitHub worker, the function that takes one is github::actions-secret::set.",
  "vault-keys.copy-engine-silent":
    "iii did not say just now whether the worker the copy is for can take one, so none is made. Try again in a minute.",
  "vault-keys.copy-title":
    "This item's name cannot name a copy: that takes letters without accents, digits, spaces, dots, dashes and underscores, about a hundred of them at most. The person renames the item in the vault.",
  "vault-keys.copy-taken":
    "A secret of the name this copy would get is there already, and connect did not make it, so it is left as it is. The person renames the item in the vault, or deletes that secret.",
  "vault-keys.copy-too-big":
    "What the item with this name holds is more than 48 KB, which is more than a copy takes.",
} as const satisfies Phrases<"vault-keys">;
