// Withings documents client_secret POST for both grants. Only a successful requesttoken
// envelope identifies the person. Never fall back to a token at the top or an API lookup.
// https://developer.withings.com/api-reference#operation/oauth2-getaccesstoken
import { Schema } from "effect";
import type { CustomFetchOptions } from "oauth4webapi";

import { readAnswerJson } from "./answer-json.ts";
import type { Service } from "./contracts.ts";
import { safeIdentity } from "./identity-filter.ts";

const endpoint = "https://wbsapi.withings.net/v2/oauth2";
const scopes = ["user.info", "user.metrics", "user.activity"];

const withingsAuth = (auth: Service["auth"]) =>
  auth.type === "oauth2" &&
  auth.issuer === "https://account.withings.com" &&
  auth.authorization_endpoint ===
    "https://account.withings.com/oauth2_user/authorize2" &&
  auth.token_endpoint === endpoint &&
  auth.client.type === "operator" &&
  auth.checks_pkce === false &&
  auth.rotating_refresh_tokens === true &&
  auth.scope_separator === "," &&
  auth.scope_param === undefined &&
  auth.scopes.length === scopes.length &&
  scopes.every((scope) => auth.scopes.includes(scope)) &&
  auth.authorization_params === undefined &&
  auth.token_path === "body";

export const withingsProfile = ({
  auth,
  api,
  identity,
  id,
  site,
  suite,
}: Service) =>
  id === "withings" &&
  site === undefined &&
  suite === undefined &&
  api.base_url === "https://wbsapi.withings.net" &&
  api.media_origins === undefined &&
  api.discovered === undefined &&
  withingsAuth(auth) &&
  identity?.from === "withings" &&
  identity.id === "body.userid" &&
  identity.name === undefined &&
  identity.path === undefined &&
  identity.url === undefined &&
  identity.confirm_url === undefined &&
  identity.issuer === undefined &&
  identity.opaque_id === undefined;

const envelope = Schema.is(
  Schema.Struct({
    status: Schema.Int,
    body: Schema.optionalKey(Schema.Unknown),
  })
);
const positive = Schema.Int.check(Schema.isGreaterThan(0));
// The reference shows an integer. Some clients describe its decimal spelling.
// Accept the same IDs in either representation, without rounding or alternate spellings.
const decimalId = Schema.String.check(
  Schema.isPattern(/^[1-9]\d{0,15}$/u),
  Schema.makeFilter((value: string) => Number.isSafeInteger(Number(value)))
);
const Grant = Schema.Struct({
  userid: Schema.Union([positive, decimalId]),
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  expires_in: positive,
  scope: Schema.NonEmptyString,
  token_type: Schema.String,
  csrf_token: Schema.optionalKey(Schema.String),
});
const grant = Schema.is(Grant);

const refused = (final = false) =>
  Response.json(
    { error: final ? "invalid_grant" : "unreadable_answer" },
    { status: 400 }
  );

/** Its statuses that say the sign-in is over, and those that say only to come back later. */
const OVER = new Set([100, 101, 102, 200, 401]);
const LATER = new Set([522, 601]);

/** A refusal said in the body of a 200, by its status: any other may be a mistake that passes. */
const refusedBy = (status: number) =>
  OVER.has(status) || LATER.has(status)
    ? refused(OVER.has(status))
    : Response.json({ error: "refused" }, { status: 400 });

const withingsIdentity = (body: typeof Grant.Type, form: URLSearchParams) => {
  const id = String(body.userid);
  return (
    safeIdentity({ id, name: id }, [
      body.access_token,
      body.refresh_token,
      body.csrf_token ?? "",
      form.get("code") ?? "",
      form.get("client_secret") ?? "",
      form.get("code_verifier") ?? "",
      form.get("refresh_token") ?? "",
    ]) ?? null
  );
};

type Options = CustomFetchOptions<"POST", URLSearchParams>;

export const withingsTransport = (
  send: (url: string, options: Options) => Promise<Response>
) => {
  let identity: { readonly id: string; readonly name: string } | null = null;
  return {
    identity: () => identity,
    request: async (url: string, options: Options) => {
      const form = options.body;
      if (url !== endpoint || (form.get("client_secret") ?? "").trim() === "") {
        return refused();
      }
      const response = await send(url, options);
      const parsed = readAnswerJson(await response.text());
      if (!response.redirected && response.status === 403) {
        // Not Withings' way to refuse, which is a status in a 200's body: a firewall may have
        // answered, so it is told as it came, with what it says of coming back.
        const later = response.headers.get("retry-after");
        return Response.json(
          {},
          {
            headers: later === null ? {} : { "retry-after": later },
            status: 403,
          }
        );
      }
      if (
        response.redirected ||
        response.status !== 200 ||
        "unread" in parsed ||
        !envelope(parsed.json)
      ) {
        return refused(response.status === 401);
      }
      const { status, body } = parsed.json;
      if (status !== 0) {
        return refusedBy(status);
      }
      if (!grant(body)) {
        // Success can have spent the previous refresh token. Never retry a partial grant.
        return refused(true);
      }
      const { access_token, refresh_token, expires_in, scope, token_type } =
        body;
      const granted = scope.split(",");
      if (
        token_type.toLowerCase() !== "bearer" ||
        !access_token.trim() ||
        !refresh_token.trim() ||
        access_token === refresh_token ||
        refresh_token === form.get("refresh_token") ||
        granted.length !== scopes.length ||
        !scopes.every((s) => granted.includes(s))
      ) {
        return refused(true);
      }
      identity = withingsIdentity(body, form);
      return Response.json({
        access_token,
        refresh_token,
        expires_in,
        scope,
        token_type,
      });
    },
  };
};
