// How SimpleLogin is reached and whose a key is: everything connect needs to offer "Link
// SimpleLogin key". The functions in this worker only ever name the service and an account.
import {
  defineService,
  given,
  ServiceRefused,
  UnexpectedAnswer,
} from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";
import { flow } from "effect/Function";
import { EvlogLogger } from "iii-effect";

const kit = defineService({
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
  // Where a person gets the key, for connect's Connections page.
  connecting: {
    key_from: {
      how: "Sign in to SimpleLogin, then API Keys, then Create, with a name such as iii.",
      url: "https://app.simplelogin.io/dashboard/api_key",
    },
  },
  id: "simplelogin",
  // SimpleLogin's who-am-I has no id; the account's email address is unique there.
  identity: { id: "email", name: "email", path: "/api/user_info" },
  name: "SimpleLogin",
});

// Any run with an @ in it: SimpleLogin echoes malformed input back ("jane@example is not a valid
// email address"), and connect may cut a long reason mid-address. An @ appears in its refusals
// only as part of an address.
const ADDRESS = /[^\s<>"'(),;:]*@[^\s<>"'(),;:]*/gu;

/** Text with every email address in it replaced by <address>. */
export const hideAddresses = (text: string) =>
  text.replaceAll(ADDRESS, "<address>");

/** Send a request as an account; a non-2xx answer is `ServiceRefused`, its reason without addresses. */
export const send = (input: ServiceCall) =>
  kit.send(input).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      Effect.fail(
        new ServiceRefused({
          reason: hideAddresses(refused.reason),
          service: refused.service,
          status: refused.status,
        })
      )
    )
  );

// A failure's message lands on the invocation's wide event, and SimpleLogin's refusals name
// addresses ("alias … already exists", "Incorrect mailbox, please recheck …"), as can a decoding
// failure that quotes what it read. Both reach the caller and the event without them.
export const service = {
  ...kit,
  /** Decode an answer with the function's schema; a mismatch is `UnexpectedAnswer`. */
  as: <A>(schema: Schema.Codec<A, unknown>) =>
    Effect.flatMap(
      flow(
        Schema.decodeUnknownEffect(schema),
        Effect.mapError(
          (issue) =>
            new UnexpectedAnswer({
              reason: hideAddresses(issue.message),
              service: kit.service.name,
            })
        )
      )
    ),
  send,
};

/** An account as a describe line names it to the person approving. */
export const accountName = (account: string | undefined) =>
  account === undefined
    ? "the default SimpleLogin account"
    : `SimpleLogin account ${account}`;

/** Puts what a function learned on its wide event, under simplelogin; undefined fields are left off. */
export const note = (
  fields: Readonly<Record<string, string | number | boolean | undefined>>
) =>
  Effect.gen(function* noteOnEvent() {
    const log = yield* EvlogLogger;
    log.set({ simplelogin: given(fields) });
  });
