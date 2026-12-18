// How Withings signs people in and where its API lives, as far as connect's description reaches,
// and the one switch that says whether a sign-in is offered at all. Connect cannot make Withings'
// token request (README.md, "Needs from Connect"), so the worker does not register this
// description and every function refuses with SignInNotOffered. The description has no identity:
// an account is known by the name it has in connect.
import { defineService } from "connect/service";
import { Context } from "effect";

/** Withings' statuses that mean the token was refused: connect renews it, then asks the person. */
export const TOKEN_REFUSED = ["100", "101", "102", "200", "401"];

const reason =
  "Connect cannot make the Withings token request or identify the person from its answer. Registering an app alone cannot enable sign-in.";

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
    // Withings documents no PKCE check for this token endpoint, so its sign-in opens in a new tab,
    // never in iii's browser (developer.withings.com).
    checks_pkce: false,
    client: { type: "operator" },
    issuer: "https://account.withings.com",
    // The old refresh token expires once the new access token is used.
    rotating_refresh_tokens: true,
    scope_separator: ",",
    scopes: ["user.info", "user.metrics", "user.activity"],
    // Withings wraps its token answer: { status, body: { userid, access_token, … } }.
    token_endpoint: "https://wbsapi.withings.net/v2/oauth2",
    token_path: "body",
    type: "oauth2",
  },
  connecting: { not_yet: reason },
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
export const NOT_OFFERED = `${reason} Withings needs action=requesttoken and returns the account as body.userid, so connect offers no Withings sign-in. Nothing was asked of Withings.`;
