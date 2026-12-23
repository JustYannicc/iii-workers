// A stand-in for Google's side of a sign-in, for trying the Connections page with the real connect
// and no Google account: a consent page with a box per permission, as Google's has, so a person can
// grant part of what was asked; Google's error page, which sends nobody back; and the token,
// renewal and who-am-I endpoints. It registers the services of the modules it is given with every
// address moved to this machine, so nothing reaches Google.
//
//   pnpm engine --with secrets --with cron --with ade
//   pnpm --filter connect dev
//   node --env-file=.env --import ./scripts/engine-check.ts packages/google-suite/live/sign-in.ts workers/gmail/src/service.ts workers/google-drive/src/service.ts
//
// On the Connections page give the Google app any client ID, then press Connect Google. Three people
// can sign in: Ada, Work, and one with a private Gmail address, who has no Workspace. It takes a sign-in only back to an address on this machine.
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { registerService } from "connect/contracts";
import { Effect, Layer } from "effect";
import type { Schema } from "effect";
import { call, layer, runMain } from "iii-effect";

import { refuseSharedEngine } from "./own-engine.ts";
import { loadServices } from "./services.ts";

refuseSharedEngine();

const PORT = Number(process.env.STAND_IN_PORT ?? "4390");
const ORIGIN = `http://127.0.0.1:${PORT}`;
/** What private Google accounts end in, which no Workspace manages. */
const PRIVATE_MAIL = "gmail.com";
const PEOPLE = new Map([
  ["ada", "ada@example.com"],
  ["work", "work@example.com"],
  ["private", `private@${PRIVATE_MAIL}`],
]);
const LIFETIME_SECONDS = 3600;

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error(
    "usage: node packages/google-suite/live/sign-in.ts <service.ts>..."
  );
  process.exit(2);
}
const services = await loadServices(paths, ORIGIN);

interface Grant {
  readonly person: string;
  readonly scope: string;
}
const codes = new Map<string, Grant & { readonly challenge: string }>();
const refreshes = new Map<string, Grant>();
const tokens = new Map<string, Grant>();

const escaped = (text: string) =>
  text.replaceAll(/[&<>"]/gu, (each) => `&#${each.codePointAt(0) ?? 0};`);

const page = (response: ServerResponse, title: string, body: string) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><title>${title}</title><meta name="viewport" content="width=device-width"><style>body{font:16px system-ui;max-width:40rem;margin:2rem auto;padding:0 1rem}label{display:block;margin:.4rem 0}button{font:inherit;margin:1rem .5rem 0 0}</style><h1>${title}</h1>${body}`
  );
};

const json = (
  response: ServerResponse,
  status: number,
  body: Schema.JsonObject
) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const back = (
  response: ServerResponse,
  redirect: string,
  given: Readonly<Record<string, string>>
) => {
  const url = URL.parse(redirect);
  if (url?.hostname !== "127.0.0.1" && url?.hostname !== "localhost") {
    json(response, 400, { error: "redirect_uri_mismatch" });
    return;
  }
  for (const [name, value] of Object.entries(given)) {
    url.searchParams.set(name, value);
  }
  response.writeHead(302, { location: url.href });
  response.end();
};

const formOf = async (request: IncomingMessage) => {
  request.setEncoding("utf-8");
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return new URLSearchParams(text);
};

const hidden = (name: string, value: string) =>
  `<input type="hidden" name="${name}" value="${escaped(value)}">`;

const consent = (response: ServerResponse, asked: URLSearchParams) => {
  const scopes = (asked.get("scope") ?? "").split(" ").filter(Boolean);
  const boxes = scopes.map(
    (scope) =>
      `<label><input type="checkbox" name="scope" value="${escaped(scope)}" checked> ${escaped(scope.replace("https://www.googleapis.com/auth/", ""))}</label>`
  );
  // Whom connect names was just signed in: Google then asks for consent alone.
  const known = asked.get("login_hint") ?? "";
  const choose = PEOPLE.has(known) ? [known] : [...PEOPLE.keys()];
  const people = choose.map(
    (id, index) =>
      `<label><input type="radio" name="person" value="${id}"${index === 0 ? " checked" : ""}> ${PEOPLE.get(id) ?? ""}</label>`
  );
  page(
    response,
    "Google (stand-in)",
    `<form method="post" action="/consent">${["redirect_uri", "state", "code_challenge"].map((name) => hidden(name, asked.get(name) ?? "")).join("")}<p>Sign in as</p>${people.join("")}<p>${scopes.length} permissions asked for</p>${boxes.join("")}<button name="answer" value="allow">Continue</button><button name="answer" value="cancel">Cancel</button><button name="answer" value="error">Show Google's error page</button></form>`
  );
};

const answered = (response: ServerResponse, form: URLSearchParams) => {
  const redirect = form.get("redirect_uri") ?? "";
  const state = form.get("state") ?? "";
  const answer = form.get("answer");
  if (answer === "error") {
    page(
      response,
      "Access blocked (stand-in)",
      "<p>Error 400: invalid_scope. Google shows this page itself and sends nobody back.</p>"
    );
    return;
  }
  if (answer === "cancel") {
    back(response, redirect, { error: "access_denied", state });
    return;
  }
  const code = randomUUID();
  const scope = form.getAll("scope").join(" ");
  codes.set(code, {
    challenge: form.get("code_challenge") ?? "",
    person: form.get("person") ?? "ada",
    scope,
  });
  back(response, redirect, { code, scope, state });
};

const issued = (grant: Grant, refresh?: string) => {
  const access = randomUUID();
  tokens.set(access, grant);
  const answer = {
    access_token: access,
    expires_in: LIFETIME_SECONDS,
    scope: grant.scope,
    token_type: "Bearer",
  };
  return refresh === undefined ? answer : { ...answer, refresh_token: refresh };
};

const token = (response: ServerResponse, form: URLSearchParams) => {
  const refresh = refreshes.get(form.get("refresh_token") ?? "");
  if (refresh !== undefined) {
    json(response, 200, issued(refresh));
    return;
  }
  const code = form.get("code") ?? "";
  const grant = codes.get(code);
  codes.delete(code);
  const proof = createHash("sha256")
    .update(form.get("code_verifier") ?? "")
    .digest("base64url");
  if (grant === undefined || grant.challenge !== proof) {
    json(response, 400, { error: "invalid_grant" });
    return;
  }
  const { person, scope } = grant;
  const kept = randomUUID();
  refreshes.set(kept, { person, scope });
  json(response, 200, issued({ person, scope }, kept));
};

const api = (
  request: IncomingMessage,
  response: ServerResponse,
  path: string
) => {
  const grant = tokens.get(
    (request.headers.authorization ?? "").replace(/^Bearer /u, "")
  );
  if (grant === undefined) {
    json(response, 401, { error: { code: 401, status: "UNAUTHENTICATED" } });
    return;
  }
  json(
    response,
    200,
    path === "/v1/userinfo"
      ? { email: PEOPLE.get(grant.person) ?? "", sub: grant.person }
      : { granted: grant.scope.split(" "), path }
  );
};

const serve = async (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", ORIGIN);
  const asked = `${request.method ?? "GET"} ${url.pathname}`;
  if (asked === "GET /o/oauth2/v2/auth") {
    consent(response, url.searchParams);
  } else if (asked === "POST /consent") {
    answered(response, await formOf(request));
  } else if (asked === "POST /token") {
    token(response, await formOf(request));
  } else {
    api(request, response, url.pathname);
  }
};

const server = createServer((request, response) => {
  void serve(request, response);
});
server.listen(PORT, "127.0.0.1");

const register = Effect.forEach(
  services,
  (service) => call(registerService, service),
  { discard: true }
).pipe(
  Effect.andThen(
    Effect.logInfo(
      `Google's sign-in is played at ${ORIGIN} for ${services.length} services`
    )
  ),
  Effect.orDie
);

runMain(
  Layer.effectDiscard(register).pipe(
    Layer.provide(
      layer({
        description: "A stand-in for Google's sign-in, for local proofs only.",
        name: "google-sign-in-stand-in",
        version: "0.0.0",
      })
    )
  )
);
