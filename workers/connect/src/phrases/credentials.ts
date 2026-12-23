// What credentials.ts says, by phrase id: connect's own words, rendered by said.ts.
import { blockedSiteWords } from "../connection-status.ts";
import type { Phrases } from "../said-spec.ts";

export const credentialsPhrases = {
  "credentials.invalid-id-token":
    "The renewed sign-in could not be shown to be this account's. Sign in again.",
  "credentials.store-silent": "the token store did not answer",
  "credentials.stopped-working": "The saved sign-in stopped working.",
  "credentials.not-turned-on":
    "{{service}} is not turned on for this account yet.",
  "credentials.key-moved":
    "{{service}} moved to another address since this key was linked. Link it again only if the new address is {{service}}.",
  "credentials.key-refused": "{{service}} refused the key.",
  "credentials.key-refused-first-use":
    "{{service}} refused the key on its first use (HTTP 401). Paste a new one.",
  "credentials.key-renewal-lost":
    "{{service}} replaced this key with a new one, which was lost before it could be saved. Make a new key there and paste it.",
  "credentials.key-renewal-unknown":
    "{{service}} was asked for a new key, and what became of it is not known yet. This is looked at again every ten minutes.",
  "credentials.no-key": "No usable key is linked to it.",
  "credentials.key-missing": "The key it points to is not in the secret store.",
  "credentials.key-issuer-moved":
    "{{service}} now takes this key at another address. Link it again only if that is {{service}}.",
  "credentials.no-client-id": "No client id is linked with its secret.",
  "credentials.client-refused": "{{service}} refused the client: {{reason}}",
  "credentials.no-user": "No user is linked with its key.",
  "credentials.code-not-renewed":
    "a sign-in by code is not renewed: the person signs in again",
  "credentials.aws-client-ran-out":
    "the client registered with AWS for this sign-in ran out",
  "credentials.removed": "It was removed.",
  "credentials.sign-in-moved":
    "{{service}} moved to another address since this account signed in. Sign in again only if the new address is {{service}}.",
  "credentials.sign-in-moved-detail":
    "signed in for one address, registered now at another",
  "credentials.issuer-moved":
    "{{suite}} now signs people in at another address. Sign in again only if that is {{suite}}.",
  "credentials.issuer-moved-detail":
    "signed in at one token endpoint, registered now at another",
  "credentials.client-gone":
    "The OAuth client this account signed in with is no longer set for {{suite}}. Sign it in again with a client picked on the Connections page.",
  "credentials.client-gone-detail":
    "its client was removed, or its client id changed, since it signed in",
  "credentials.nothing-to-renew": "It has no sign-in to renew.",
  "credentials.no-sign-in": "No usable sign-in is saved for it.",
  "credentials.no-refresh-token":
    "{{service}} stopped accepting it and gave nothing to renew it with.",
  "credentials.amazon-device-gone":
    "Amazon no longer accepts this device for {{service}}: it was removed at Amazon, or its sign-in ended there. Sign in again.",
  "credentials.app-secret-gone":
    "{{suite}}'s client secret is no longer here, so this sign-in can't be renewed. Give the app's client secret again on the Connections page.",
  "credentials.renewal-fails":
    "{{service}} keeps refusing to renew this sign-in. iii asks again every hour; signing in again fixes it at once.",
  "credentials.renewal-refused":
    "{{service}} refused to renew this sign-in without saying why. It is asked once more before that counts.",
  "credentials.no-longer-accepted":
    "{{service}} no longer accepts the saved sign-in.",
  "credentials.coded": "{{code}}: {{reason}}",
  "credentials.not-saved-renamed":
    "the sign-in could not be saved under the new name",
  "credentials.not-saved": "the sign-in could not be saved in the token store",
  "credentials.sign-in-finishing":
    "a sign-in of this account is still finishing; try again in a moment",
  "credentials.site-not-sent-to": blockedSiteWords("{{service}}"),
} as const satisfies Phrases<"credentials">;
