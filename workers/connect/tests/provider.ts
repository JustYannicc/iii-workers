// A stand-in service: a real OAuth authorization server and API over HTTP on this machine. Its
// refresh tokens rotate the way Todoist's do, and its switches produce each failure on demand.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { OAuthService } from "../src/contracts.ts";
import CLOUDFLARE from "./fixtures/cloudflare-answers.json" with { type: "json" };

/** What the stand-in service does, and what it has seen. */
export interface Provider {
  readonly service: OAuthService;
  /** Seconds an access token lasts. */
  lifetime: number;
  /** Leave expires_in out of a token answer, which RFC 6749 5.1 allows. */
  omitsLifetime: boolean;
  omitsScope: boolean;
  /** Answer a token's scope as a JSON list, as Twitch does, not a space-separated string. */
  scopeAsList: boolean;
  /** Refuse an API request without a Client-Id header, as Twitch does. */
  wantsClientId: boolean;
  /** The person removed the app: every token and refresh token is refused. */
  revoked: boolean;
  /** Refuse every renewal while the access tokens it gave still work. */
  refusesRenewals: boolean;
  /** The token endpoint answers 503. */
  down: boolean;
  /** Who the next consent is given by. */
  person: { id: string; email: string };
  /** Answer the next renewal by dropping the connection, after the refresh token was replaced. */
  loseNextAnswer: boolean;
  /** Replace the refresh token at every renewal, as Todoist does. Off: it stays the same. */
  rotates: boolean;
  /** Repeated consent can return just an access token. */
  omitRefreshOnConsent: boolean;
  /** The status a granted token answer comes with: 200, or 201 as Zendesk sends. */
  tokenStatus: number;
  /** Fields a granted token answer carries beside the tokens. */
  tokenExtra: Readonly<Record<string, number>>;
  /** Called on each renewal, before it is answered: for a test of what happens meanwhile. */
  onRefresh: (() => void) | undefined;
  /** Runs when a renewal is refused, before the answer goes out. */
  onRefusal: (() => void) | undefined;
  registrations: number;
  /**
   * How the next requests for its addresses and for an app of connect's own go wrong, one each, before
   * the provider answers as ever: the connection is dropped, or it answers with that status.
   */
  readonly startsWrong: Record<
    "addresses" | "registration",
    ("dropped" | number)[]
  >;
  readonly registeredNames: unknown[];
  /** The scopes it gives an app that registers itself, said in its answer; it says nothing of them while empty. */
  gives: string[];
  readonly registeredRedirects: unknown[];
  /** Renewals that were granted. */
  refreshes: number;
  /** Every request to the token endpoint, answered or not. */
  tokenRequests: number;
  /** Every renewal that was asked for, granted or not. */
  refreshRequests: number;
  /** A spent refresh token came back after its minute of grace: the service revoked everything. */
  replays: number;
  apiCalls: string[];
  /** What the API answers in place of who a request is from: 503 while it is away, 429 at a limit. */
  meStatus: number | undefined;
  /** The access token the API accepts right now. */
  accessToken: string | undefined;
  /** Makes the API refuse one access token. */
  readonly expire: (accessToken: string) => void;
  /** Makes the API refuse the current access token while its refresh token stays good. */
  readonly expireAccessToken: () => void;
  /** What the browser would do: give consent and come back with a code. */
  readonly consent: (authorizeUrl: string) => Record<string, string>;
  /** Answer as Slack does: tokens under authed_user, scopes in user_scope, a refused token as 200. */
  slack: boolean;
  /** Cloudflare's recorded answers for a key the stand-in does not know. */
  cloudflare: boolean;
  /**
   * The content type those answers, and refusesInBody's, come with: JSON, or text/plain for a
   * service that sends JSON under a type that is not JSON.
   */
  refusalType: string;
  /**
   * A token or key the stand-in does not know (an access token expired included) answered as
   * Cloudflare answers a token that is no token: its 403 saying "Invalid access token".
   */
  refusesInBody: boolean;
  /** Keys it knows that may not list zones: a 403 with a code no entry lists. */
  zonesDenied: Set<string>;
  /** The zones a key sees, in the order the service lists them, where not the one example zone. */
  zonesOf: Map<string, readonly { id: string; name: string }[]>;
  /** Clients of a person's own that may get tokens by themselves, by id. */
  readonly clients: Map<
    string,
    { secret: string; person: { id: string; email: string } }
  >;
  /** Tokens given to such clients. */
  machineTokens: number;
  /** Scopes the person unticks on the consent page. */
  withhold: string[];
  /** Scopes every token answer says were granted beside those asked for, which nobody asked for. */
  grantExtra: string[];
  /** The scopes the last consent page asked for. */
  asked: string[];
  /** The client secret each token request came with, or "" without one. */
  readonly clientSecrets: string[];
  /** How many token requests named no client secret at all, not even an empty one. */
  withoutSecret: number;
  /** The client id each token request came with, or "" without one, in the same order. */
  readonly clientIds: string[];
  /** API keys the API accepts in x-api-key, and whose each is. */
  readonly keys: Map<string, { id: string; email: string }>;
  /** The headers of every request that reached the other origin's open page. */
  readonly away: Record<string, string | string[] | undefined>[];
  /** Runs when a request that is never answered has arrived. */
  onUnanswered: (() => void) | undefined;
  /** The headers of every API request. */
  readonly headers: Record<string, string | string[] | undefined>[];
}

const read = async (request: IncomingMessage): Promise<string> => {
  request.setEncoding("utf-8");
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text;
};

const parse = (text: string): unknown => JSON.parse(text);
const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? { ...value } : {};

const portOf = (server: ReturnType<typeof createServer>): number => {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the stand-in service is not listening");
  }
  return address.port;
};

const json = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

/** The start of a zip archive: its local file header, then bytes that are no text. */
const ZIP = Buffer.from([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0xff, 0xfe, 0x00,
]);

/** The file the stand-in API serves: every byte value once, then a PNG's signature. */
export const FILE = Buffer.concat([
  Buffer.from(Array.from({ length: 256 }, (_, index) => index)),
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
]);

/** What goes wrong next for a request at `path`, when it is one of a sign-in's start. */
const startsWrongAt = (
  { startsWrong }: Pick<Provider, "startsWrong">,
  path: string
): ("dropped" | number)[] => {
  if (path === "/.well-known/oauth-authorization-server") {
    return startsWrong.addresses;
  }
  return path === "/register" ? startsWrong.registration : [];
};

export const startProvider = async (): Promise<Provider> => {
  let issued = 0;
  const codes = new Map<
    string,
    { challenge: string; person: Provider["person"]; scope: string }
  >();
  const grants = new Map<
    string,
    { person: Provider["person"]; scope: string }
  >();
  const tokens = new Map<string, Provider["person"]>();
  const hooks: Pick<Provider, "meStatus" | "onRefusal" | "onUnanswered"> = {
    meStatus: undefined,
    onRefusal: undefined,
    onUnanswered: undefined,
  };
  const state = {
    ...hooks,
    accessToken: undefined as string | undefined,
    apiCalls: [] as string[],
    asked: [] as string[],
    clientSecrets: [] as string[],
    withoutSecret: 0,
    clientIds: Array.of<string>(),
    headers: [] as Record<string, string | string[] | undefined>[],
    keys: new Map<string, { id: string; email: string }>(),
    withhold: [] as string[],
    grantExtra: Array.of<string>(),
    slack: false,
    /**
     * Cloudflare's answers (fixtures/cloudflare-answers.json, as api.cloudflare.com gave them to
     * made-up tokens) for a key it does not know; and the keys it knows that may not list zones.
     */
    cloudflare: false,
    refusalType: "application/json",
    refusesInBody: false,
    zonesDenied: new Set<string>(),
    zonesOf: new Map<string, readonly { id: string; name: string }[]>(),
    clients: new Map<
      string,
      { secret: string; person: { id: string; email: string } }
    >(),
    machineTokens: 0,
    away: [] as Record<string, string | string[] | undefined>[],
    down: false,
    lifetime: 3600,
    omitsLifetime: false,
    omitsScope: false,
    loseNextAnswer: false,
    scopeAsList: false,
    wantsClientId: false,
    person: { email: "ada@example.com", id: "u-1" },
    refreshRequests: 0,
    tokenRequests: 0,
    refreshes: 0,
    gives: Array.of<string>(),
    registrations: 0,
    startsWrong: { addresses: [], registration: [] },
    registeredNames: Array.of<unknown>(),
    registeredRedirects: Array.of<unknown>(),
    replays: 0,
    revoked: false,
    refusesRenewals: false,
    rotates: true,
    omitRefreshOnConsent: false,
    tokenExtra: {},
    tokenStatus: 200,
    onRefresh: undefined as (() => void) | undefined,
  };
  // Refresh tokens that were replaced, with the answer their replacement got. For a minute a
  // spent one gets that access token again, without a refresh token; after that it is a replay.
  const spent = new Map<string, { access: string; at: number }>();
  const GRACE_MS = 60_000;

  const issue = (person: Provider["person"], scope: string) => {
    issued += 1;
    const access = `access-${issued}`;
    const refresh = `refresh-${issued}`;
    tokens.set(access, person);
    grants.set(refresh, { person, scope });
    state.accessToken = access;
    const said = [scope, ...state.grantExtra].filter(Boolean).join(" ");
    const scopes = state.scopeAsList ? said.split(" ").filter(Boolean) : said;
    const lifetime: Record<string, number> = {};
    if (!state.omitsLifetime) {
      lifetime.expires_in = state.lifetime;
    }
    return {
      access_token: access,
      ...lifetime,
      refresh_token: refresh,
      scope: state.omitsScope ? undefined : scopes,
      token_type: "Bearer",
      ...state.tokenExtra,
    };
  };

  const noRenewals = () => state.revoked || state.refusesRenewals;
  // A renewal the service will not grant. Slack refuses with 200 and ok: false, as it does
  // everything.
  const refuseRenewal = (response: ServerResponse) => {
    state.onRefusal?.();
    json(
      response,
      state.slack ? 200 : 400,
      state.slack
        ? { error: "invalid_refresh_token", ok: false }
        : {
            error: "invalid_grant",
            error_description: "The refresh token is invalid.",
          }
    );
  };

  // A client of the person's own asks for a token with its secret, as Tailscale's do.
  const machine = (request: IncomingMessage, response: ServerResponse) => {
    const basic = (request.headers.authorization ?? "").replace(/^Basic /u, "");
    const [id, secret] = Buffer.from(basic, "base64")
      .toString("utf-8")
      .split(":");
    // RFC 6749 2.3.1: both are form-encoded inside basic auth.
    const owner =
      id === undefined ? undefined : state.clients.get(decodeURIComponent(id));
    if (
      owner === undefined ||
      owner.secret !== decodeURIComponent(secret ?? "")
    ) {
      // As RFC 6749 5.2 says for a client that used basic auth: a 401 with a challenge.
      response.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": 'Basic realm="token"',
      });
      response.end(JSON.stringify({ error: "invalid_client" }));
      return;
    }
    state.machineTokens += 1;
    const { refresh_token: _none, ...answer } = issue(owner.person, "");
    json(response, 200, answer);
  };

  // A renewal granted: counted, and whatever the test does meanwhile.
  const granted = () => {
    state.refreshes += 1;
    state.onRefresh?.();
  };

  const recordClient = (form: URLSearchParams) => {
    state.clientSecrets.push(form.get("client_secret") ?? "");
    state.withoutSecret += form.has("client_secret") ? 0 : 1;
    state.clientIds.push(form.get("client_id") ?? "");
  };

  const token = async (request: IncomingMessage, response: ServerResponse) => {
    const form = new URLSearchParams(await read(request));
    state.tokenRequests += 1;
    recordClient(form);
    if (state.down) {
      response.writeHead(503).end("down");
      return;
    }
    if (form.get("grant_type") === "client_credentials") {
      machine(request, response);
      return;
    }
    if (form.get("grant_type") === "authorization_code") {
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (code === undefined || code.challenge !== challenge) {
        json(response, 400, { error: "invalid_grant" });
        return;
      }
      const consent = issue(code.person, code.scope);
      const { refresh_token: _refresh, ...accessOnly } = consent;
      const answer = state.omitRefreshOnConsent ? accessOnly : consent;
      // As Slack does: the person's token under authed_user, called a user token.
      json(
        response,
        state.tokenStatus,
        state.slack
          ? {
              // The app's own bot token beside the person's: never theirs.
              access_token: "bot-access",
              app_id: "A1",
              authed_user: { ...answer, token_type: "user" },
              ok: true,
              refresh_token: "bot-refresh",
              scope: "bot:only",
              token_type: "bot",
            }
          : answer
      );
      return;
    }
    const refresh = form.get("refresh_token") ?? "";
    state.refreshRequests += 1;
    const again = spent.get(refresh);
    if (again !== undefined && !state.revoked) {
      if (Date.now() - again.at > GRACE_MS) {
        state.replays += 1;
        state.revoked = true;
      } else {
        json(response, 200, {
          access_token: again.access,
          expires_in: state.lifetime,
          token_type: "Bearer",
          ...state.tokenExtra,
        });
        return;
      }
    }
    const grant = grants.get(refresh);
    if (noRenewals() || grant === undefined) {
      refuseRenewal(response);
      return;
    }
    granted();
    if (!state.rotates) {
      const { refresh_token: _kept, ...answer } = issue(
        grant.person,
        grant.scope
      );
      grants.delete(_kept);
      json(response, state.tokenStatus, answer);
      return;
    }
    // Rotation: a refresh token works once.
    grants.delete(refresh);
    const answer = issue(grant.person, grant.scope);
    spent.set(refresh, { access: answer.access_token, at: Date.now() });
    if (state.loseNextAnswer) {
      state.loseNextAnswer = false;
      request.socket.destroy();
      return;
    }
    // Slack renews a person's token at the top of its answer, still calling it a user token.
    json(
      response,
      state.tokenStatus,
      state.slack ? { ...answer, ok: true, token_type: "user" } : answer
    );
  };

  // Who a request is from: a token, a key in x-api-key, or a key with its user as basic auth.
  const personOf = (request: IncomingMessage) => {
    const authorization = request.headers.authorization ?? "";
    const bearer = authorization.replace(/^Bearer /u, "");
    const basic = /^Basic (?<both>.+)$/u.exec(authorization)?.groups?.both;
    const [user, key] =
      basic === undefined
        ? []
        : Buffer.from(basic, "base64").toString("utf-8").split(":");
    const byBasic = key === undefined ? undefined : state.keys.get(key);
    const person =
      tokens.get(bearer) ??
      state.keys.get(String(request.headers["x-api-key"] ?? "")) ??
      (byBasic?.email === user ? byBasic : undefined);
    return { bearer, person };
  };

  // Answers that are not the echo of a request, by path.
  const special: Readonly<
    Record<
      string,
      (
        request: IncomingMessage,
        response: ServerResponse,
        url: URL,
        bearer: string
      ) => Promise<void> | void
    >
  > = {
    // Slack's api.test can repeat the caller's error in its own JSON.
    "/api/api.test": (_request, response, url) => {
      json(response, 200, { error: url.searchParams.get("error"), ok: false });
    },
    // An API that hands the caller's own credential back, as some profiles and links do.
    "/api/echo": (_request, response, _url, bearer) => {
      json(response, 200, {
        link: `https://x.example.com/?key=${encodeURIComponent(bearer)}`,
        token: bearer,
      });
    },
    // The file again, in pieces and without saying how long it is.
    "/api/chunked": (_request, response) => {
      response.writeHead(200, { "content-type": "image/png" });
      for (let at = 0; at < FILE.length; at += 16) {
        response.write(FILE.subarray(at, at + 16));
      }
      response.end();
    },
    // A profile holding a permanent credential of the service's own, as Todoist's does.
    "/api/profile": (_request, response, _url, bearer) => {
      json(response, 200, {
        email: "ada@example.com",
        echo: bearer,
        token: "permanent-key",
      });
    },
    // A file as it is: every byte value, so nothing may be read as text on the way.
    "/api/file": (_request, response) => {
      response.writeHead(200, { "content-type": "image/png" });
      response.end(FILE);
    },
    // What a delete answers that worked: no body at all.
    // An endpoint that answers every key, a valid one included, as Cloudflare answers a token that
    // is no token: a caller may ask a path whose 4xx body says so.
    "/api/says-no-token": (_request, response) => {
      response
        .writeHead(CLOUDFLARE.zones_made_up_token.status, {
          "content-type": "application/json",
        })
        .end(CLOUDFLARE.zones_made_up_token.body);
    },
    // A file a caller fetches whose text is a refusal of the token, as Slack's: served as text,
    // and the same served as JSON, for a caller who asks for it as bytes.
    "/api/file-says-no-token": (_request, response) => {
      response
        .writeHead(200, { "content-type": "text/plain" })
        .end('{"ok":false,"error":"invalid_auth"}');
    },
    "/api/file-says-no-token.json": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end('{"ok":false,"error":"invalid_auth"}');
    },
    "/api/gone": (_request, response) => {
      response.writeHead(204).end();
    },
    // Who a token with no user in it is, by what it can see: its zones, as a DNS provider lists them.
    "/api/zones": (request, response) => {
      // A token the service knows that may not list zones: Cloudflare's answer for a refusal of
      // permission, written by hand from its documented message (no real one was recorded). It
      // shares its code, 9109, with the answer to a token that is no token.
      if (state.zonesDenied.has(String(request.headers["x-api-key"] ?? ""))) {
        const denied = CLOUDFLARE.zones_valid_token_without_permission;
        response
          .writeHead(denied.status, { "content-type": "application/json" })
          .end(denied.body);
        return;
      }
      json(response, 200, {
        result: state.zonesOf.get(
          String(request.headers["x-api-key"] ?? "")
        ) ?? [{ id: "zone-1", name: "example.com" }],
        success: true,
      });
    },
    // A redirect to a host of the local network over plain HTTP, which connect never follows.
    "/api/to-near": (_request, response) => {
      response
        // check-public: allow-next-line a made-up host of a local network, which connect never follows to
        .writeHead(302, { location: "http://printer.local/api/me" })
        .end();
    },
    // A redirect over HTTPS to this machine on a closed port: a near host connect may never reach
    // for a declared service.
    "/api/to-near-https": (_request, response) => {
      response
        // check-public: allow-next-line loopback on a closed port, a near host the test needs refused
        .writeHead(302, { location: "https://127.0.0.1:1/api/me" })
        .end();
    },
    // A redirect within the API, and one to another origin (localhost against 127.0.0.1).
    "/api/hop": (_request, response) => {
      response.writeHead(302, { location: "/api/me" }).end();
    },
    "/api/away": (_request, response, url) => {
      response
        .writeHead(302, {
          location: `http://localhost:${url.port}/open/headers`,
        })
        .end();
    },
    // No answer: the connection is dropped, or stays open for as long as the caller waits.
    "/api/dropped": (request) => {
      request.socket.destroy();
    },
    "/api/unanswered": () => {
      state.onUnanswered?.();
    },
    "/api/refused": (_request, response) => {
      json(response, 422, { error: "too short" });
    },
    // What arrived, as text, handed straight back, as a careless API might.
    "/api/body": async (request, response) => {
      request.setEncoding("utf-8");
      let received = "";
      for await (const chunk of request) {
        received += String(chunk);
      }
      json(response, 200, { received });
    },
    // Answers holding a number too large for a double, written as text since JSON.stringify
    // cannot write one: a token beside it, a refusal in a 200, and a token to capture.
    // Answers that are not JSON: truncated JSON under three types, JSON labelled as text, an error
    // page, a job's log, a zip and an empty body.
    "/api/truncated-json": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end('{"access_token":"cut-secret-0123456789","id":');
    },
    "/api/truncated-text": (_request, response) => {
      response
        .writeHead(200, { "content-type": "text/plain" })
        .end('  {"access_token":"cut-secret-0123456789","id":');
    },
    "/api/truncated-bytes": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/octet-stream" })
        .end('\u{FEFF}[{"access_token":"cut-secret-0123456789"');
    },
    "/api/json-as-text": (_request, response) => {
      response
        .writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        .end('{"access_token":"plain-secret-0123456789","id":1}');
    },
    "/api/error-page": (_request, response) => {
      response
        .writeHead(502, { "content-type": "text/html; charset=utf-8" })
        .end(
          "<html><body>Bad gateway: access_token=page-secret-0123456789</body></html>"
        );
    },
    "/api/job-log": (_request, response) => {
      response
        .writeHead(200, { "content-type": "text/plain" })
        .end(
          "Running job 7\nexport access_token=$CI_JOB_TOKEN\nJob succeeded\n"
        );
    },
    "/api/archive": (_request, response) => {
      response.writeHead(200, { "content-type": "application/zip" }).end(ZIP);
    },
    "/api/empty": (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" }).end();
    },
    // A token after a byte order mark, and a token given twice, its second copy a decoy.
    "/api/bom": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end('\u{FEFF}{"access_token":"bom-secret-0123456789","id":1}');
    },
    "/api/duplicate": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(
          '{"access_token":"dup-secret-0123456789","access_token":"[withheld]","id":1}'
        );
    },
    "/api/huge-number": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end('{"access_token":"huge-secret-0123456789","n":1e400,"m":-1e400}');
    },
    "/api/huge-refusal": (_request, response) => {
      response
        .writeHead(200, { "content-type": "application/json" })
        .end('{"ok":false,"error":"invalid_auth","n":1e400}');
    },
    "/api/mint-huge": (_request, response) => {
      response
        .writeHead(201, { "content-type": "application/json" })
        .end('{"id":"t-3","token":"minted-secret-0123456789","n":1e400}');
    },
    // An answer with a field name holding a backslash.
    "/api/backslash-name": (_request, response) => {
      json(response, 200, { "odd\\name": 1, password: "kept-back" });
    },
    // A token made for the caller, in the answer, as a create-token endpoint hands one back.
    "/api/mint": (_request, response) => {
      json(response, 201, { id: "t-1", token: "minted-secret-0123456789" });
    },
    // The same, with the token as an object, not a text.
    "/api/mint-object": (_request, response) => {
      json(response, 201, {
        id: "t-2",
        token: { secret: "minted-secret-0123456789" },
      });
    },
    // The same, as plain text rather than JSON.
    "/api/mint-text": (_request, response) => {
      response
        .writeHead(201, { "content-type": "text/plain" })
        .end("token=minted-secret-0123456789");
    },
    // The JSON that arrived, written back with every character past ASCII as a \u escape, as
    // some APIs write JSON.
    "/api/reflect": async (request, response) => {
      request.setEncoding("utf-8");
      let received = "";
      for await (const chunk of request) {
        received += String(chunk);
      }
      // Each UTF-16 unit of a character past ASCII, read from its UTF-16 bytes.
      const ascii = received.replaceAll(/[\u{80}-\u{10FFFF}]/gv, (char) => {
        const bytes = Buffer.from(char, "utf16le");
        return Array.from(
          { length: bytes.length / 2 },
          (_, unit) =>
            `\\u${bytes
              .readUInt16LE(unit * 2)
              .toString(16)
              .padStart(4, "0")}`
        ).join("");
      });
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(ascii);
    },
    // What arrived, as bytes: its type, length and a digest.
    "/api/upload": async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        if (chunk instanceof Uint8Array) {
          chunks.push(Buffer.from(chunk));
        }
      }
      const received = Buffer.concat(chunks);
      json(response, 200, {
        bytes: received.length,
        sha256: createHash("sha256").update(received).digest("hex"),
        type: request.headers["content-type"],
      });
    },
  };

  const api = async (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL
  ) => {
    state.apiCalls.push(`${request.method} ${url.pathname}${url.search}`);
    state.headers.push({ ...request.headers });
    if (state.wantsClientId && request.headers["client-id"] === undefined) {
      json(response, 400, { error: "client id is missing" });
      return;
    }
    const { bearer, person } = personOf(request);
    if (person === undefined && state.refusesInBody) {
      response
        .writeHead(CLOUDFLARE.zones_made_up_token.status, {
          "content-type": state.refusalType,
        })
        .end(CLOUDFLARE.zones_made_up_token.body);
      return;
    }
    if (person === undefined && state.cloudflare) {
      const key = String(request.headers["x-api-key"] ?? "");
      let answer = CLOUDFLARE.zones_made_up_token;
      if (key === "") {
        answer = CLOUDFLARE.zones_no_header;
      } else if (key.length <= 3) {
        answer = CLOUDFLARE.zones_three_characters;
      }
      response
        .writeHead(answer.status, { "content-type": state.refusalType })
        .end(answer.body);
      return;
    }
    if (state.revoked || person === undefined) {
      if (state.slack) {
        json(response, 200, { error: "invalid_auth", ok: false });
        return;
      }
      json(response, 401, { error: "unauthorized" });
      return;
    }
    if (url.pathname === "/user") {
      json(response, 200, { id: Number(person.id), login: person.email });
      return;
    }
    if (url.pathname === "/api/me") {
      if (state.meStatus !== undefined) {
        json(response, state.meStatus, { error: "not_now" });
        return;
      }
      json(response, 200, person);
      return;
    }
    const answer = special[url.pathname];
    if (answer !== undefined) {
      await answer(request, response, url, bearer);
      return;
    }
    const sent = await read(request);
    json(response, 200, {
      body: sent === "" ? null : parse(sent),
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    });
  };

  const server = createServer((request, response) => {
    const handle = async () => {
      // Each host it is reached at is a site of its own, with its own issuer.
      const origin = `http://${request.headers.host ?? `127.0.0.1:${portOf(server)}`}`;
      const url = new URL(request.url ?? "/", origin);
      const wrong = startsWrongAt(state, url.pathname).shift();
      if (wrong === "dropped") {
        request.socket.destroy();
      } else if (wrong !== undefined) {
        json(response, wrong, { error: "invalid_client_metadata" });
      } else if (url.pathname === "/.well-known/oauth-authorization-server") {
        json(response, 200, {
          authorization_endpoint: `${origin}/authorize`,
          code_challenge_methods_supported: ["S256"],
          issuer: origin,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          token_endpoint: `${origin}/token`,
        });
      } else if (url.pathname === "/register") {
        const registration = fieldsOf(parse(await read(request)));
        state.registeredNames.push(registration.client_name);
        state.registeredRedirects.push(registration.redirect_uris);
        state.registrations += 1;
        json(response, 201, {
          ...registration,
          client_id: `client-${state.registrations}`,
          scope: state.gives.length === 0 ? undefined : state.gives.join(" "),
        });
      } else if (url.pathname === "/token") {
        await token(request, response);
      } else if (url.pathname === "/open/headers") {
        // Anyone may call it. What it was sent is kept for the test to read.
        state.away.push({ ...request.headers });
        json(response, 200, {});
      } else if (url.pathname === "/user" || url.pathname.startsWith("/api/")) {
        await api(request, response, url);
      } else {
        response.writeHead(404).end();
      }
    };
    void handle();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const origin = `http://127.0.0.1:${portOf(server)}`;

  const provider: Provider = Object.assign(state, {
    consent: (authorizeUrl: string) => {
      const url = new URL(authorizeUrl);
      issued += 1;
      const code = `code-${issued}`;
      state.asked = (
        url.searchParams.get(state.slack ? "user_scope" : "scope") ?? ""
      )
        .split(" ")
        .filter((scope) => scope !== "");
      codes.set(code, {
        challenge: url.searchParams.get("code_challenge") ?? "",
        person: state.person,
        scope: state.asked
          .filter((scope) => !state.withhold.includes(scope))
          .join(" "),
      });
      return { code, state: url.searchParams.get("state") ?? "" };
    },
    expire: (accessToken: string) => {
      tokens.delete(accessToken);
    },
    expireAccessToken: () => {
      if (state.accessToken !== undefined) {
        tokens.delete(state.accessToken);
      }
    },
    service: {
      api: { base_url: origin },
      auth: {
        client: { type: "dynamic" },
        issuer: origin,
        rotating_refresh_tokens: true,
        scopes: ["read", "write"],
        type: "oauth2",
      },
      id: "tasks",
      identity: { id: "id", name: "email", path: "/api/me" },
      name: "Tasks",
    } satisfies OAuthService,
  });
  return provider;
};
