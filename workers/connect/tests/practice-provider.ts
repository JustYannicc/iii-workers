// A service to click through on a scratch engine, with a consent page in a real browser:
//   pnpm --filter connect practice
// It is an OAuth server on this machine that lets anyone in as Ada, and a worker that registers
// "Practice" with connect. Its page answers as Google's does (Cross-Origin-Opener-Policy), which
// cuts the tab from the page that opened it. Nothing here is a real account.
import "iii-effect/private";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Layer, Schema } from "effect";
import { layer, runMain } from "iii-effect";

import type { OAuthService } from "../src/contracts.ts";
import { defineService } from "../src/kit.ts";

const PORT = Number(process.env.PRACTICE_PORT ?? "4977");
const ISSUER = `http://127.0.0.1:${PORT}`;

const codes = new Map<string, string>();
/** Tokens given since this started. Start it again and every account needs a new sign-in. */
const tokens = new Set<string>();
const issue = () => {
  const token = randomUUID();
  tokens.add(token);
  return token;
};
const Registering = Schema.Struct({
  redirect_uris: Schema.Array(Schema.String),
});

const json = (response: ServerResponse, status: number, body: Schema.Json) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const attribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

const bodyOf = async (request: IncomingMessage) => {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
  }
  return body;
};

/** Where the consent page's two links go: back to connect with a code, or with a refusal. */
const answers = (asked: URLSearchParams) => {
  const back = (answer: Readonly<Record<string, string>>) => {
    const url = new URL(asked.get("redirect_uri") ?? ISSUER);
    for (const [name, value] of Object.entries(answer)) {
      url.searchParams.set(name, value);
    }
    url.searchParams.set("state", asked.get("state") ?? "");
    url.searchParams.set("iss", ISSUER);
    return attribute(url.href);
  };
  const code = randomUUID();
  codes.set(code, asked.get("code_challenge") ?? "");
  return { allow: back({ code }), cancel: back({ error: "access_denied" }) };
};

const consent = (response: ServerResponse, asked: URLSearchParams) => {
  const { allow, cancel } = answers(asked);
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cross-origin-opener-policy": "same-origin",
  });
  response.end(
    `<!doctype html><title>Practice sign-in</title><h1>Let iii use Practice?</h1><p><a id="allow" href="${allow}">Allow</a> <a id="cancel" href="${cancel}">Cancel</a></p>`
  );
};

const exchange = async (request: IncomingMessage, response: ServerResponse) => {
  const asked = new URLSearchParams(await bodyOf(request));
  const challenge = codes.get(asked.get("code") ?? "");
  codes.delete(asked.get("code") ?? "");
  const proof = createHash("sha256")
    .update(asked.get("code_verifier") ?? "")
    .digest("base64url");
  const granted =
    asked.get("grant_type") === "refresh_token"
      ? tokens.has(asked.get("refresh_token") ?? "")
      : proof === challenge;
  json(
    response,
    granted ? 200 : 400,
    granted
      ? {
          access_token: issue(),
          expires_in: 3600,
          refresh_token: issue(),
          scope: "read",
          token_type: "bearer",
        }
      : { error: "invalid_grant" }
  );
};

const answer = async (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", ISSUER);
  switch (url.pathname) {
    case "/.well-known/oauth-authorization-server": {
      json(response, 200, {
        authorization_endpoint: `${ISSUER}/authorize`,
        authorization_response_iss_parameter_supported: true,
        code_challenge_methods_supported: ["S256"],
        issuer: ISSUER,
        registration_endpoint: `${ISSUER}/register`,
        response_types_supported: ["code"],
        token_endpoint: `${ISSUER}/token`,
        token_endpoint_auth_methods_supported: ["none"],
      });
      return;
    }
    case "/register": {
      const asked = Schema.decodeUnknownSync(
        Schema.fromJsonString(Registering)
      )(await bodyOf(request));
      json(response, 201, {
        client_id: "practice-client",
        redirect_uris: asked.redirect_uris,
        token_endpoint_auth_method: "none",
      });
      return;
    }
    case "/authorize": {
      consent(response, url.searchParams);
      return;
    }
    case "/token": {
      await exchange(request, response);
      return;
    }
    default: {
      const token = request.headers.authorization?.replace(/^bearer /iu, "");
      if (token !== undefined && tokens.has(token)) {
        json(response, 200, { email: "ada@example.com", id: "ada" });
      } else {
        json(response, 401, { error: "invalid_token" });
      }
    }
  }
};

const practice: OAuthService = {
  api: { base_url: ISSUER },
  auth: {
    checks_pkce: true,
    client: { type: "dynamic" },
    issuer: ISSUER,
    scopes: ["read"],
    type: "oauth2",
  },
  id: "practice",
  identity: { id: "id", name: "email", path: "/me" },
  name: "Practice",
};

const provider = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.sync(() =>
      createServer((request, response) => {
        void answer(request, response);
      }).listen(PORT, "127.0.0.1")
    ),
    (server) => Effect.sync(() => server.close())
  )
);

runMain(
  Layer.mergeAll(provider, defineService(practice).registered).pipe(
    Layer.provide(
      layer({
        connections: { needs: ["account"] },
        description: "A made-up service to try connect's sign-ins with.",
        name: "practice",
        version: "0.0.0",
      })
    )
  )
);
