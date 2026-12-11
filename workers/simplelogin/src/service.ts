// How SimpleLogin is reached and whose a key is: everything connect needs to offer "Link
// SimpleLogin key". The functions in this worker only ever name the service and an account.
import { defineService, given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

export const service = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://app.simplelogin.io",
    // SimpleLogin hands out credentials of its own on a few endpoints this worker never calls
    // (signing in, making a key, a web-session token); were one reached, connect blanks them.
    withhold: [
      "api_key",
      "mfa_key",
      { fields: ["token"], path: "/api/user/cookie_token" },
    ],
  },
  // The API key from SimpleLogin's API Keys page, sent as it is in the Authentication header.
  auth: { in: "header", name: "Authentication", type: "api_key" },
  id: "simplelogin",
  // SimpleLogin's who-am-I has no id; the account's email address is unique there.
  identity: { id: "email", name: "email", path: "/api/user_info" },
  name: "SimpleLogin",
});

/** Puts what a function learned on its wide event, under simplelogin; undefined fields are left off. */
export const note = (
  fields: Readonly<Record<string, string | number | boolean | undefined>>
) =>
  Effect.gen(function* noteOnEvent() {
    const log = yield* EvlogLogger;
    log.set({ simplelogin: given(fields) });
  });
