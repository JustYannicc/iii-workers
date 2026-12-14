// How Withings signs people in and where its API lives, as far as connect's description reaches,
// and the one switch that says whether a sign-in is offered at all. Connect cannot make Withings'
// token request (README.md, "Needs from Connect"), so the worker does not register this
// description and every function refuses with SignInNotOffered. The description has no identity:
// an account is known by the name it has in connect.
import { defineService } from "connect/service";
import { Context } from "effect";

/** Withings' statuses that mean the token was refused: connect renews it, then asks the person. */
export const TOKEN_REFUSED = ["100", "101", "102", "200", "401"];

export const service = defineService({
  api: {
    // The only origin the account's token is ever sent to.
    base_url: "https://wbsapi.withings.net",
    // Withings answers a refused token with HTTP 200 and a numeric status in the body.
    token_refused: { field: "status", values: TOKEN_REFUSED },
  },
  auth: {
    authorization_endpoint:
      "https://account.withings.com/oauth2_user/authorize2",
    client: { type: "operator" },
    issuer: "https://account.withings.com",
    // A new refresh token comes with every renewal, and the old one stops working.
    rotating_refresh_tokens: true,
    scope_separator: ",",
    scopes: ["user.info", "user.metrics", "user.activity"],
    // Withings wraps its token answer: { status, body: { userid, access_token, … } }.
    token_endpoint: "https://wbsapi.withings.net/v2/oauth2",
    token_path: "body",
    type: "oauth2",
  },
  // Where whoever runs the engine registers the app, for connect's Connections page.
  connecting: {
    app_from: {
      how: "Create an application in the Withings developer dashboard, with the address shown here as its callback; it gives the client ID and secret.",
      url: "https://developer.withings.com/dashboard/",
    },
  },
  id: "withings",
  name: "Withings",
});

/**
 * Whether a Withings sign-in is offered. It is `refused`: connect cannot exchange Withings' code
 * nor read who signed in from the token answer. Tests set `offered` to exercise the requests the
 * worker sends with a sign-in.
 */
export const SignIn = Context.Reference<"refused" | "offered">(
  "withings/SignIn",
  { defaultValue: () => "refused" }
);

/** Why no Withings account can be connected, for a person to read. */
export const NOT_OFFERED =
  "Connect cannot make Withings' token request (an extra action=requesttoken field, client credentials in the form, an answer wrapped in { status, body }, identity from the answer's userid), so connect offers no Withings sign-in and no Withings account can be connected. Nothing was asked of Withings.";
