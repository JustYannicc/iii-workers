// Atlassian on this machine, for proving a product's worker on an engine with no real account:
// the sign-in (an authorize page that consents at once, and a token endpoint whose refresh tokens
// rotate) and the who-am-I, with every other request answered by the product's fake. Run connect
// and the worker with ATLASSIAN_STAND_IN set to its address.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

/** A request to the product's API, as its fake reads it. */
export interface Request {
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
  /** An upload, as connect passes one on: the bytes base64-encoded, and their type. */
  readonly body_base64?: string;
  readonly content_type?: string;
}
/** The fake's answer: a status and a body sent as JSON. */
export interface Answer {
  readonly status: number;
  /** JSON, or for a download (the request asked `answer: "base64"`) the bytes as base64. */
  readonly body: unknown;
  /** The answer's type, for a download. */
  readonly content_type?: string;
}

const read = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks);
};

/** A request's body as the fake reads it: JSON parsed, anything else as base64 bytes. */
const bodyOf = (raw: Buffer, type: string | undefined) => {
  if (raw.length === 0) {
    return {};
  }
  if (type === undefined || type.includes("json")) {
    return {
      body: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(
        raw.toString("utf-8")
      ),
    };
  }
  return { body_base64: raw.toString("base64"), content_type: type };
};

const send = (response: ServerResponse, status: number, body: unknown) => {
  if (body === null || status === 204) {
    response.writeHead(status).end();
    return;
  }
  response
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(body));
};

const TokenRequest = Schema.Record(Schema.String, Schema.String);

const fieldsOf = (text: string, type: string | undefined) =>
  type?.includes("json") === true
    ? new Map(
        Object.entries(
          Schema.decodeUnknownSync(Schema.fromJsonString(TokenRequest))(text)
        )
      )
    : new Map(new URLSearchParams(text));

/** Serve the stand-in on loopback at `port`, the product's API answered by `fake`. */
export const serveStandIn = (
  port: number,
  fake: (request: Request) => Answer
) => {
  const ME = {
    account_id: "u-1",
    email: "ada@example.com",
    name: "Ada Example",
  };

  let issued = 0;
  const codes = new Map<string, string>();
  const access = new Set<string>();
  const refresh = new Map<string, string>();

  const tokens = (scope: string) => {
    issued += 1;
    const token = `access-${issued}`;
    const renewal = `refresh-${issued}`;
    access.add(token);
    refresh.set(renewal, scope);
    return {
      access_token: token,
      expires_in: 3600,
      refresh_token: renewal,
      scope,
      token_type: "Bearer",
    };
  };

  const signIn = async (request: IncomingMessage, response: ServerResponse) => {
    const raw = await read(request);
    const fields = fieldsOf(
      raw.toString("utf-8"),
      request.headers["content-type"]
    );
    const grant = fields.get("grant_type");
    const scope =
      grant === "authorization_code"
        ? codes.get(fields.get("code") ?? "")
        : refresh.get(fields.get("refresh_token") ?? "");
    if (scope === undefined) {
      send(response, 403, { error: "invalid_grant" });
      return;
    }
    // Codes are used once; refresh tokens rotate.
    codes.delete(fields.get("code") ?? "");
    refresh.delete(fields.get("refresh_token") ?? "");
    send(response, 200, tokens(scope));
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    const log = (status: number) => {
      console.log(`${request.method} ${url.pathname} ${status}`);
    };
    if (url.pathname === "/authorize") {
      issued += 1;
      const code = `code-${issued}`;
      codes.set(code, url.searchParams.get("scope") ?? "");
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      response.writeHead(302, { location: back.toString() }).end();
      log(302);
      return;
    }
    if (url.pathname === "/oauth/token" && request.method === "POST") {
      await signIn(request, response);
      log(response.statusCode);
      return;
    }
    const bearer = request.headers.authorization?.replace(/^Bearer /u, "");
    if (bearer === undefined || !access.has(bearer)) {
      send(response, 401, { message: "Unauthorized" });
      log(401);
      return;
    }
    if (url.pathname === "/me") {
      send(response, 200, ME);
      log(200);
      return;
    }
    const raw = await read(request);
    const answer = fake({
      ...bodyOf(raw, request.headers["content-type"]),
      method: request.method ?? "GET",
      path: url.pathname,
      // A name repeated (`fields=a&fields=b`) reaches the fake as one comma-joined value.
      query: Object.fromEntries(
        [...new Set(url.searchParams.keys())].map((name) => [
          name,
          url.searchParams.getAll(name).join(","),
        ])
      ),
    });
    if (answer.content_type !== undefined && typeof answer.body === "string") {
      // A download: the bytes as they are, under their own type.
      response
        .writeHead(answer.status, { "content-type": answer.content_type })
        .end(Buffer.from(answer.body, "base64"));
    } else {
      send(response, answer.status, answer.body);
    }
    log(answer.status);
  };

  const server = createServer((request, response) => {
    const answer = async () => {
      try {
        await handle(request, response);
      } catch (error) {
        console.error(error);
        send(response, 500, { message: "stand-in failed" });
      }
    };
    void answer();
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`Atlassian stand-in on http://127.0.0.1:${port}`);
  });
  return server;
};
