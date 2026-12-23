// The fake Zoho's accounts server: sign-in, tokens and who is signed in, answering as Zoho's
// OAuth documentation says Zoho does (https://www.zoho.com/accounts/protocol/oauth.html). One
// person, one server-based client; the consent page agrees at once.
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";

/** One person at the fake Zoho. */
export interface Person {
  readonly subject: string;
  readonly email: string;
  readonly first: string;
  readonly last: string;
}

/** The client the operator registered at the fake Zoho. */
export interface Client {
  readonly id: string;
  readonly secret: string;
}

export interface Answer {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body: unknown;
}

/** How an ID token writes its issuer: as Zoho's guide shows it, or as its discovery document does. */
export type Issuer = "host" | "address";

// Zoho answers a refused token request with 200 and an error field.
const refused = (error: string): Answer => ({ body: { error }, status: 200 });

const token = () => `1000.${randomBytes(16).toString("hex")}`;

// https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html
// The regional issuer and example claims, with a synthetic signature for the direct token response.
const idToken = (
  client: Client,
  person: Person,
  domain: string,
  issuer: Issuer
) => {
  const issued = Math.floor(Date.now() / 1000);
  const claims = {
    name: person.first,
    aud: client.id,
    azp: client.id,
    email: person.email,
    email_verified: true,
    exp: issued + 3600,
    iat: issued,
    iss:
      issuer === "host" ? `accounts.${domain}` : `https://accounts.${domain}`,
    sub: person.subject,
  };
  const header = Buffer.from(
    JSON.stringify({ key_id: "example", alg: "RS256", typ: "JWS" })
  );
  const payload = Buffer.from(JSON.stringify(claims));
  return `${header.toString("base64")}.${payload.toString("base64")}.+/8=`;
};

/** The accounts server, and the access tokens the API accepts. */
export const accounts = (options: {
  readonly person: Person;
  readonly client: Client;
  /** The data centre's domain the fake plays, such as zoho.test. */
  readonly domain: string;
  /** What `location` the callback carries, as Zoho's multi-DC sign-in does. */
  readonly location: string;
  readonly issuer?: Issuer;
  /** Answer only the product's scopes, leaving out those the ID token itself shows. */
  readonly quiet?: boolean;
}) => {
  const {
    client,
    domain,
    issuer = "host",
    location,
    person,
    quiet = false,
  } = options;
  const codes = new Map<string, { redirect: string; scopes: string[] }>();
  const refresh = new Map<string, string[]>();
  /** Access tokens, with the scopes they carry. */
  const access = new Map<string, string[]>();

  const tokenAnswer = (scopes: string[], withRefresh: boolean) => {
    const accessToken = token();
    access.set(accessToken, scopes);
    const answer: Record<string, unknown> = {
      access_token: accessToken,
      api_domain: `https://www.zohoapis.${domain.replace(/^zoho\./u, "")}`,
      expires_in: 3600,
      scope: scopes
        .filter((scope) => !quiet || scope.startsWith("ZOHOPEOPLE."))
        .join(" "),
      token_type: "Bearer",
    };
    if (withRefresh && scopes.includes("openid") && scopes.includes("email")) {
      answer.id_token = idToken(client, person, domain, issuer);
    }
    if (withRefresh) {
      const refreshToken = token();
      refresh.set(refreshToken, scopes);
      answer.refresh_token = refreshToken;
    }
    return answer;
  };

  /** The browser at the consent page: agree, and go back with a code. */
  const consent = (url: URL): Answer => {
    const query = url.searchParams;
    if (query.get("client_id") !== client.id) {
      return { body: "Invalid Client", status: 400 };
    }
    const redirect = query.get("redirect_uri") ?? "";
    const scopes = (query.get("scope") ?? "").split(",").filter(Boolean);
    const code = token();
    codes.set(code, { redirect, scopes });
    const back = new URL(redirect);
    back.searchParams.set("state", query.get("state") ?? "");
    back.searchParams.set("code", code);
    back.searchParams.set("location", location);
    back.searchParams.set("accounts-server", `https://accounts.${domain}`);
    return { body: "", headers: { location: back.href }, status: 302 };
  };

  const exchange = (form: URLSearchParams): Answer => {
    if (
      form.get("client_id") !== client.id ||
      form.get("client_secret") !== client.secret
    ) {
      return refused("invalid_client");
    }
    if (form.get("grant_type") === "authorization_code") {
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (code === undefined || code.redirect !== form.get("redirect_uri")) {
        return refused("invalid_code");
      }
      return { body: tokenAnswer(code.scopes, true), status: 200 };
    }
    if (form.get("grant_type") === "refresh_token") {
      const scopes = refresh.get(form.get("refresh_token") ?? "");
      // Zoho keeps the refresh token: a renewal gives a new access token only.
      return scopes === undefined
        ? refused("invalid_code")
        : { body: tokenAnswer(scopes, false), status: 200 };
    }
    return refused("unsupported_grant_type");
  };

  /** The scopes of the access token a request carries, if it carries a good one. */
  const scopesOf = (authorization: string | undefined) => {
    const match = /^(?:Bearer|Zoho-oauthtoken) (?<token>\S+)$/u.exec(
      authorization ?? ""
    );
    return access.get(match?.groups?.token ?? "");
  };

  return {
    /** Forget every token, as when the person removes the app at Zoho. */
    revoke: () => {
      access.clear();
      refresh.clear();
    },
    route: (
      method: string,
      url: URL,
      body: string,
      authorization?: string
    ): Answer | undefined => {
      if (method === "GET" && url.pathname === "/oauth/v2/userinfo") {
        const scopes = scopesOf(authorization);
        if (scopes === undefined) {
          return { body: {}, status: 401 };
        }
        return {
          body: {},
          status: scopes.includes("openid") ? 200 : 403,
        };
      }
      if (method === "GET" && url.pathname === "/oauth/v2/auth") {
        return consent(url);
      }
      if (method === "POST" && url.pathname === "/oauth/v2/token") {
        return exchange(new URLSearchParams(body));
      }
      return undefined;
    },
    scopesOf,
  };
};
