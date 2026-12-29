// What keys.ts says, by phrase id: connect's own words, rendered by said.ts. No phrase names a
// key's reference, an account's label or a person: only the service a key is for.
import type { Phrases } from "../said-spec.ts";

export const keysPhrases = {
  "keys.not-found":
    "connect could not find this key in the secret store. Check the name, and that connect may read it.",
  "keys.unreadable": "connect could not read this key: {{why}}",
  "keys.stored-owner-only":
    "{{service}}'s key is used only by the part of this server it belongs to, so a key already kept here is not connected from here. Paste the key to connect it.",
  "keys.unreachable":
    "{{service}} couldn't be reached to check the key. Try again in a moment.",
  "keys.withheld":
    "{{service}} said who the key is for in a form connect will not keep: it could hold the key. Try once more; if it says so again, the description of {{service}} reads the wrong field for who signed in, and whoever runs this engine should correct it.",
  "keys.answered-200": "answered, but not with whose the key is",
  "keys.answered-402": "wants a payment for this key first (HTTP 402)",
  "keys.answered-403": "does not let this key ask whose it is (HTTP 403)",
  "keys.answered-404":
    "has nothing where connect asks whose the key is (HTTP 404)",
  "keys.answered-429":
    "is too busy to answer now (HTTP 429). Try again in a minute",
  "keys.answered-server":
    "had trouble answering (HTTP {{status}}). Try again later",
  "keys.answered-other":
    "answered HTTP {{status}} when connect asked whose the key is",
  "keys.refused": "{{service}} refused the key. Check it was copied whole.",
  "keys.refused-401":
    "{{service}} refused the key (HTTP 401). Check it was copied whole.",
  "keys.refused-with-user":
    "{{service}} refused the email address or the key (HTTP 401). Check both. If they are right, the company may not allow keys.",
  "keys.user-not-let-in":
    "{{service}} does not let this key in (HTTP 403). The company may not allow keys, or this person may not use that site.",
  "keys.nothing-at-site":
    "There is no {{service}} at that address (HTTP 404). Check the address.",
  "keys.check-answered":
    "{{service}} {{meant}}. This is the check, not necessarily your key.",
  "keys.takes-client":
    "{{service}} takes a client: say its client id, with its secret by reference.",
  "keys.takes-user":
    "{{service}} takes the key with a user: say which, such as the account's email.",
  "keys.user-colon": "A user cannot hold a colon.",
  "keys.client-secret": "This key is an OAuth app's client secret, not a key.",
  "keys.linked-elsewhere":
    "This key is already linked to another account. Remove that account first to use the key here.",
  "keys.is-sign-in": "This is where connect keeps a sign-in, not a key.",
  "keys.shared":
    "This key is not given to connect alone. Give the key on the Accounts page, or keep it in the secret store with connect as its only reader.",
  "keys.no-such-field": "{{service}} asks for no field of that name",
  "keys.field-empty":
    "Give every field {{service}} asks for beside the key; one is empty.",
  "keys.wrong-person":
    "This account is another person's, not the one this key is for.",
  "keys.other-account":
    "{{service}} says this key is for another account than the one it would replace. Remove this account first, then paste the key again.",
  "keys.already-linked":
    "This key is already linked as another account of {{suite}}.",
  "keys.meanwhile":
    "This account was connected or changed while this key was checked. Look at it, then try again.",
  "keys.signs-in":
    "{{service}} is connected by signing in, not with a key. Use connect::accounts::sign-in.",
  "keys.not-kept": "The key could not be kept. Try again in a moment.",
  "keys.store-refused":
    "The key could not be kept in the secret store. Try again in a moment.",
} as const satisfies Phrases<"keys">;
