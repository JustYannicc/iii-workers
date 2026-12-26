// How SimpleLogin is reached and whose a key is: everything connect needs to offer "Link
// SimpleLogin key". The functions in this worker only ever name the service and an account.
import { defineService, given, UnexpectedAnswer } from "connect/service";
import type { ReadingPost, ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";
import { flow } from "effect/Function";
import { EvlogLogger } from "iii-effect";

const kit = defineService({
  api: {
    // The only origin the account's key is ever sent to.
    base_url: "https://app.simplelogin.io",
    // How many aliases there are, and how many a free account may have. A paid one has no such cap,
    // though the answer names it there too.
    limits: {
      answers: [
        {
          name: "aliases",
          path: "/api/stats",
          unit: "aliases",
          used: "/nb_alias",
        },
        {
          limit: "/max_alias_free_plan",
          name: "aliases",
          only_if: { at: "/is_premium", is: false },
          path: "/api/user_info",
          unit: "aliases",
        },
      ],
      headers: [],
    },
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
    plans_url: "https://simplelogin.io/pricing/",
    key_from: {
      how: "Sign in to SimpleLogin, then API Keys, then Create, with a name such as iii.",
      url: "https://app.simplelogin.io/dashboard/api_key",
    },
  },
  id: "simplelogin",
  vendor_reads: [
    "simplelogin::aliases::list",
    "simplelogin::aliases::get",
    "simplelogin::mailboxes::list",
  ],
  vendor_sites: ["app.simplelogin.io"],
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

/**
 * Send a request as an account; a non-2xx answer is `ServiceRefused`, with SimpleLogin's status
 * and connect's words for it. SimpleLogin's own refusals name addresses ("alias … already
 * exists"), and connect passes none of their words on.
 */
export const send = (input: ServiceCall | ReadingPost) => kit.send(input);

// A failure's message lands on the invocation's wide event, and a decoding failure may quote what
// it read: it reaches the caller and the event without the addresses in it.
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
