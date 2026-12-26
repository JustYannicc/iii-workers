// A stand-in for the parts of AWS an Identity Center sign-in reaches, on loopback: the OIDC API
// (RegisterClient, StartDeviceAuthorization, CreateToken), the access portal
// (GetRoleCredentials, Logout) and a signed origin that checks SigV4 the way AWS does.
import { createHash, createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

import type { Service } from "../src/contracts.ts";

export const DEVICE_CODE = "stand-in-device-code-0123456789";
export const KEYS = {
  accessKeyId: "ASIASTANDINKEY000001",
  secretAccessKey: "stand-in-secret-access-key-0123456789abcdef",
  sessionToken: "stand-in-session-token-0123456789abcdefghijklmnop",
} as const;
export const CLIENT_SECRET = "stand-in-client-secret-0123456789";
export const REFRESH_TOKEN = "stand-in-refresh-token-0123456789";

export interface AwsStandIn {
  readonly url: string;
  /** The description's portal address, with {region} where the region goes. */
  readonly portal: string;
  /** What the next poll of CreateToken answers: pending once, or until told otherwise (hold), approved, declined or expired. */
  answer: "approve" | "decline" | "expired" | "hold" | "pending";
  /** StartDeviceAuthorization's verificationUriComplete: its page, with the code filled in. */
  link: string;
  /** StartDeviceAuthorization's verificationUri: the same page, as AWS names it without a code. */
  page: string;
  /** What one of the OIDC API's calls refuses with, when it does. */
  refusal:
    | {
        readonly at: "/client/register" | "/device_authorization" | "/token";
        /** Left out, the answer names no error, as one of a firewall's does. */
        readonly code?: string;
        /** The exception's name, where AWS says it in `__type` alone. */
        readonly type?: string;
        /** Null in most of AWS's answers, or what is wrong with the organization's KMS key. */
        readonly reason?: string | null;
        readonly status: number;
      }
    | undefined;
  /** The code StartDeviceAuthorization hands out for the person to confirm. */
  userCode: string;
  /** How long that code can be approved, as StartDeviceAuthorization says it. */
  expiresInSeconds: number;
  intervalSeconds: number;
  polls: number;
  /** Role-credential requests so far, by role. */
  readonly roleAsks: string[];
  /** Access tokens handed out, newest last. */
  readonly tokens: string[];
  /** Tokens the portal no longer takes. */
  readonly deadTokens: Set<string>;
  readonly logouts: string[];
  /** What the signed origin last saw, and whether its signature held. */
  last: {
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly verified: boolean;
  };
  readonly startUrls: string[];
  readonly close: () => Promise<void>;
}

const Given = Schema.Struct({
  clientSecret: Schema.optionalKey(Schema.String),
  grantType: Schema.optionalKey(Schema.String),
  refreshToken: Schema.optionalKey(Schema.String),
  startUrl: Schema.optionalKey(Schema.String),
});
const readGiven = Schema.decodeUnknownSync(Schema.fromJsonString(Given));
const readPort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

const read = async (request: IncomingMessage): Promise<string> => {
  request.setEncoding("utf-8");
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text;
};

/** What the stand-in answers in a JSON body. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [name: string]: JsonValue };

const json = (
  response: ServerResponse,
  status: number,
  body: Readonly<Record<string, JsonValue | undefined>>
) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const hmac = (key: Buffer | string, text: string) =>
  createHmac("sha256", key).update(text).digest();
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const AUTHORIZATION =
  /^AWS4-HMAC-SHA256 Credential=(?<key>[^/]+)\/(?<scope>[^,]+), SignedHeaders=(?<signed>[^,]+), Signature=(?<signature>[0-9a-f]+)$/u;

/** Checks a SigV4 Authorization header as AWS does, for the stand-in's keys. */
const verify = (
  method: string,
  url: URL,
  headers: Readonly<Record<string, string>>,
  body: string
): boolean => {
  const groups = AUTHORIZATION.exec(headers.authorization ?? "")?.groups;
  if (groups?.key !== KEYS.accessKeyId) {
    return false;
  }
  const { scope = "", signed = "", signature = "" } = groups;
  const [date = "", region = "", service = ""] = scope.split("/");
  const canonical = [
    method,
    url.pathname,
    "",
    signed
      .split(";")
      .map((name) => `${name}:${headers[name]?.trim() ?? ""}\n`)
      .join(""),
    signed,
    sha256(body),
  ].join("\n");
  const toSign = [
    "AWS4-HMAC-SHA256",
    headers["x-amz-date"] ?? "",
    scope,
    sha256(canonical),
  ].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${KEYS.secretAccessKey}`, date), region), service),
    "aws4_request"
  );
  return hmac(key, toSign).toString("hex") === signature;
};

// The portal's paths, under the region the description's address puts first, or at its root, as
// a path connect::request sends resolves there.
const PORTAL =
  /^(?:\/[a-z]{2}(?:-[a-z]+)+-\d)?\/(?<rest>assignment\/.+|federation\/credentials|logout)$/u;

export const startAwsStandIn = async (): Promise<AwsStandIn> => {
  let issued = 0;
  const issue = (response: ServerResponse) => {
    issued += 1;
    const token = `stand-in-portal-token-${issued}-0123456789`;
    stand.tokens.push(token);
    json(response, 200, {
      accessToken: token,
      expiresIn: 3600,
      refreshToken: REFRESH_TOKEN,
      tokenType: "Bearer",
    });
  };

  const createToken = (given: typeof Given.Type, response: ServerResponse) => {
    if (given.clientSecret !== CLIENT_SECRET) {
      json(response, 400, { error: "invalid_client" });
    } else if (given.grantType === "refresh_token") {
      if (given.refreshToken === REFRESH_TOKEN) {
        issue(response);
      } else {
        json(response, 400, { error: "invalid_grant" });
      }
    } else {
      stand.polls += 1;
      const now = stand.answer;
      if (now === "pending") {
        stand.answer = "approve";
        json(response, 400, { error: "authorization_pending" });
      } else if (now === "hold") {
        json(response, 400, { error: "authorization_pending" });
      } else if (now === "decline") {
        json(response, 400, { error: "access_denied" });
      } else if (now === "expired") {
        json(response, 400, { error: "expired_token" });
      } else {
        issue(response);
      }
    }
  };

  const portal = (
    rest: string,
    url: URL,
    token: string,
    response: ServerResponse
  ) => {
    if (!stand.tokens.includes(token) || stand.deadTokens.has(token)) {
      json(response, 401, { message: "Session token not found or invalid" });
    } else if (rest === "logout") {
      stand.logouts.push(token);
      stand.deadTokens.add(token);
      response.writeHead(200).end();
    } else if (rest === "federation/credentials") {
      const role = url.searchParams.get("role_name") ?? "";
      stand.roleAsks.push(role);
      if (role === "Throttled") {
        response.setHeader("Retry-After", "90");
        json(response, 429, { message: "Portal busy" });
      } else if (role === "NotAssigned") {
        json(response, 403, { message: "No access" });
      } else {
        json(response, 200, {
          roleCredentials: { ...KEYS, expiration: Date.now() + 3_600_000 },
        });
      }
    } else {
      json(response, 200, { accountList: [{ accountId: "123456789012" }] });
    }
  };

  const signedOrigin = (
    url: URL,
    method: string,
    headers: Readonly<Record<string, string>>,
    body: string,
    response: ServerResponse
  ) => {
    stand.last = {
      body,
      headers,
      verified: verify(method, url, headers, body),
    };
    if (url.pathname === "/throttled") {
      response.setHeader("Retry-After", "90");
      json(response, 429, { message: "Origin busy" });
      return;
    }
    if (url.pathname === "/moved") {
      const location = "https://files.example.net/kept/1?part=7";
      response.writeHead(307, { "content-type": "text/plain", location });
      response.end(`This has been moved to ${location}.`);
      return;
    }
    if (url.pathname === "/refusal") {
      response.writeHead(200, { "content-type": headers.accept });
      response.end('{"error":"invalid_auth"}');
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "mcp-session-id": "session-1",
      "x-amz-request-id": "kept-back",
    });
    // An answer that repeats the keys, as a careless server might.
    response.end(
      `event: message\ndata: {"echo":"${KEYS.secretAccessKey} ${KEYS.sessionToken} ${KEYS.accessKeyId}"}\n\n`
    );
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = await read(request);
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [
        name,
        String(value),
      ])
    );
    const given = body.startsWith("{") ? readGiven(body) : {};
    const inPortal = PORTAL.exec(url.pathname)?.groups;
    if (stand.refusal?.at === url.pathname) {
      const { code, reason, status, type } = stand.refusal;
      // What is left out here is left out of the answer.
      json(response, status, { __type: type, error: code, reason });
    } else if (url.pathname === "/client/register") {
      json(response, 200, {
        clientId: "stand-in-client",
        clientSecret: CLIENT_SECRET,
        clientSecretExpiresAt: Math.floor(Date.now() / 1000) + 90 * 86_400,
      });
    } else if (url.pathname === "/device_authorization") {
      stand.startUrls.push(given.startUrl ?? "");
      json(response, 200, {
        deviceCode: DEVICE_CODE,
        expiresIn: stand.expiresInSeconds,
        interval: stand.intervalSeconds,
        userCode: stand.userCode,
        verificationUri: stand.page,
        verificationUriComplete: stand.link,
      });
    } else if (url.pathname === "/token") {
      createToken(given, response);
    } else if (inPortal?.rest !== undefined) {
      portal(
        inPortal.rest,
        url,
        headers["x-amz-sso_bearer_token"] ?? "",
        response
      );
    } else if (
      url.pathname === "/mcp" ||
      url.pathname === "/refusal" ||
      url.pathname === "/moved" ||
      url.pathname === "/throttled"
    ) {
      signedOrigin(url, request.method ?? "GET", headers, body, response);
    } else {
      json(response, 404, { message: "not here" });
    }
  };

  const server = createServer((request, response) => {
    if (request.url === "/gone") {
      // Taken, and never answered.
      request.socket.destroy();
      return;
    }
    void handle(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const url = `http://127.0.0.1:${readPort(server.address()).port}`;
  const stand: AwsStandIn = {
    answer: "pending",
    close: async () => {
      server.close();
      await once(server, "close");
    },
    deadTokens: new Set(),
    expiresInSeconds: 600,
    last: { body: "", headers: {}, verified: false },
    link: "https://device.sso.us-east-1.amazonaws.com/?user_code=WXYZ-1234",
    logouts: [],
    intervalSeconds: 0,
    page: "https://device.sso.us-east-1.amazonaws.com/",
    polls: 0,
    portal: `${url}/{region}`,
    refusal: undefined,
    roleAsks: [],
    startUrls: [],
    tokens: [],
    url,
    userCode: "WXYZ-1234",
  };
  return stand;
};

/** The description the aws worker registers, at the stand-in. */
export const describeAws = (stand: AwsStandIn): Service => ({
  api: {
    base_url: stand.portal,
    pass_headers: ["mcp-session-id"],
    send_headers: ["mcp-session-id", "mcp-protocol-version"],
    signed: [
      {
        base_url: stand.url,
        name: "mcp",
        region: "us-east-1",
        service: "aws-mcp",
      },
    ],
  },
  auth: { scopes: ["sso:account:access"], type: "aws_identity_center" },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    name: "AWS access portal URL",
    region: "Identity Center region",
  },
});
