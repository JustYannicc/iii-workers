// A stand-in for the parts of Amazon an Amazon device sign-in reaches, on loopback, answering as
// mkb79/Audible's code reads Amazon: the code pair, the registration asked with it (401
// Unauthorized while the person has not entered the code), renewal, removing the device, and one
// API endpoint that says which token it was given. Nothing here reaches Amazon.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { Schema } from "effect";

export const PUBLIC_CODE = "CB7XK";
export const POLL_SECONDS = 1;
export const PRIVATE_CODE = "stand-in-private-code-0123456789";
export const REFRESH_TOKEN = "Atnr|stand-in-refresh-token-0123456789";
export const ADP_TOKEN = "{enc:stand-in-adp-token-0123456789}";
export const PRIVATE_KEY = "stand-in-device-private-key-0123456789";
export const CUSTOMER_ID = "amzn1.account.AFQWERTY4LOVELACE";
export const CUSTOMER_NAME = "Ada Lovelace";

/** What the stand-in answers in a JSON body. */
type JsonValue =
  | string
  | number
  | boolean
  | readonly JsonValue[]
  | { readonly [name: string]: JsonValue };

export interface AmazonStandIn {
  readonly url: string;
  /** The stand-in's own host and port, as a store a description lists. */
  readonly host: string;
  /** The customer a registration says signed in: CUSTOMER_ID unless a test sets another. */
  customer: string;
  /**
   * The customer's name a registration gives, from the device it registers: CUSTOMER_NAME unless a
   * test sets another.
   */
  customerName: (device: {
    readonly serial: string;
    readonly type: string;
  }) => string;
  /** Registrations answered 401 Unauthorized before one succeeds: the person entering the code. */
  pending: number;
  /** How long the registration's access token lasts, as Amazon sends it: text. */
  lifetime: string;
  /** What /auth/token answers instead of a token, as Amazon refusing a removed device would. */
  refuseRenewal:
    | { readonly status: number; readonly body: JsonValue }
    | undefined;
  /** /auth/deregister answers 500 while this is set. */
  deregisterFails: boolean;
  /** Access tokens handed out, newest last. */
  readonly tokens: string[];
  /** Tokens the API no longer takes. */
  readonly deadTokens: Set<string>;
  /** Every request, in order: method, path, and the host it was addressed to. */
  readonly seen: string[];
  /** The bodies of the code-pair and registration requests. */
  readonly codePairs: CodePairAsk[];
  readonly registrations: RegistrationAsk[];
  /** The forms /auth/token was sent. */
  readonly renewals: Readonly<Record<string, string>>[];
  /** What /auth/deregister was sent: its body and the token in x-amz-access-token. */
  readonly deregisters: { readonly body: unknown; readonly token: string }[];
  /** The access-token header the API endpoint last saw. */
  lastToken: string | undefined;
  readonly close: () => Promise<void>;
}

const readPort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));
const readJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown)
);
const CodePairRequest = Schema.Struct({
  code_data: Schema.Struct({
    device_serial: Schema.String,
    device_type: Schema.String,
    domain: Schema.String,
  }),
  code_properties: Schema.Struct({
    code_duration: Schema.String,
    code_length: Schema.String,
  }),
});
export type CodePairAsk = typeof CodePairRequest.Type;
const readCodePair = Schema.decodeUnknownSync(CodePairRequest);
const Registration = Schema.Struct({
  auth_data: Schema.Struct({
    code_pair: Schema.Struct({
      private_code: Schema.String,
      public_code: Schema.String,
    }),
  }),
  registration_data: Schema.Struct({
    device_serial: Schema.String,
    device_type: Schema.String,
  }),
});
export type RegistrationAsk = typeof Registration.Type;
const readRegistration = Schema.decodeUnknownSync(Registration);
const isText = Schema.is(Schema.String);

const read = async (request: IncomingMessage): Promise<string> => {
  request.setEncoding("utf-8");
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text;
};

const json = (response: ServerResponse, status: number, body: JsonValue) => {
  // The next stand-in can get this port before fetch notices the old socket closed.
  response.writeHead(status, {
    connection: "close",
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
};

const closed = async (server: Server) => {
  server.close();
  await once(server, "close");
};

/** Tries for a port that is free on both loopbacks. */
const PORT_TRIES = 20;

/**
 * A server on each loopback, at one port: a store named localhost may resolve to ::1 before
 * 127.0.0.1. Not one server on every address: the system may give that a port which another
 * program has on 127.0.0.1 alone, and that program would answer in its place.
 */
const onBothLoopbacks = async (make: () => Server) => {
  for (let tries = 0; tries < PORT_TRIES; tries += 1) {
    const four = make();
    four.listen({ host: "127.0.0.1", port: 0 });
    // eslint-disable-next-line no-await-in-loop -- the next port only when this one is taken
    await once(four, "listening");
    const { port } = readPort(four.address());
    const six = make();
    six.listen({ host: "::1", port });
    try {
      // eslint-disable-next-line no-await-in-loop -- as above
      await once(six, "listening");
      return { port, servers: [four, six] };
    } catch {
      // eslint-disable-next-line no-await-in-loop -- as above
      await closed(four);
    }
  }
  throw new Error("no port is free on both loopbacks");
};

export const startAmazonStandIn = async (): Promise<AmazonStandIn> => {
  const stand: Omit<AmazonStandIn, "close" | "host" | "url"> = {
    codePairs: [],
    customer: CUSTOMER_ID,
    customerName: () => CUSTOMER_NAME,
    deadTokens: new Set<string>(),
    deregisterFails: false,
    deregisters: [],
    lastToken: undefined,
    lifetime: "3600",
    pending: 0,
    refuseRenewal: undefined,
    registrations: [],
    renewals: [],
    seen: [],
    tokens: [],
  };
  const issue = () => {
    const token = `Atna|stand-in-access-token-${stand.tokens.length + 1}`;
    stand.tokens.push(token);
    return token;
  };

  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const text = await read(request);
    stand.seen.push(
      `${request.method} ${url.pathname} ${request.headers.host}`
    );
    if (url.pathname === "/auth/create/codepair") {
      stand.codePairs.push(readCodePair(readJson(text)));
      json(response, 200, {
        expires_in: 600,
        polling_interval_in_seconds: POLL_SECONDS,
        private_code: PRIVATE_CODE,
        public_code: PUBLIC_CODE,
      });
      return;
    }
    if (url.pathname === "/auth/register") {
      const body = readRegistration(readJson(text));
      stand.registrations.push(body);
      if (body.auth_data.code_pair.private_code !== PRIVATE_CODE) {
        json(response, 400, {
          response: { error: { code: "InvalidValue", message: "wrong pair" } },
        });
        return;
      }
      if (stand.pending > 0) {
        stand.pending -= 1;
        json(response, 401, {
          response: {
            error: { code: "Unauthorized", message: "not entered yet" },
          },
        });
        return;
      }
      json(response, 200, {
        response: {
          success: {
            extensions: {
              customer_info: {
                name: stand.customerName({
                  serial: body.registration_data.device_serial,
                  type: body.registration_data.device_type,
                }),
                user_id: stand.customer,
              },
              device_info: {
                device_serial_number: body.registration_data.device_serial,
                device_type: body.registration_data.device_type,
              },
            },
            tokens: {
              bearer: {
                access_token: issue(),
                expires_in: stand.lifetime,
                refresh_token: REFRESH_TOKEN,
              },
              mac_dms: {
                adp_token: ADP_TOKEN,
                device_private_key: PRIVATE_KEY,
              },
              website_cookies: [{ Name: "session-id", Value: "stand-in" }],
            },
          },
        },
      });
      return;
    }
    if (url.pathname === "/auth/token") {
      const form = Object.fromEntries(new URLSearchParams(text));
      stand.renewals.push(form);
      if (stand.refuseRenewal !== undefined) {
        json(response, stand.refuseRenewal.status, stand.refuseRenewal.body);
        return;
      }
      if (form.source_token !== REFRESH_TOKEN) {
        json(response, 400, { error: "invalid_grant" });
        return;
      }
      json(response, 200, {
        access_token: issue(),
        expires_in: 3600,
        token_type: "bearer",
      });
      return;
    }
    if (url.pathname === "/auth/deregister") {
      stand.deregisters.push({
        body: readJson(text),
        token: String(request.headers["x-amz-access-token"] ?? ""),
      });
      if (stand.deregisterFails) {
        json(response, 500, { error: "stand-in is down" });
        return;
      }
      json(response, 200, { response: { success: {} } });
      return;
    }
    // The API: it takes only a live access token, in x-amz-access-token.
    const token = request.headers["x-amz-access-token"];
    stand.lastToken = isText(token) ? token : undefined;
    if (
      stand.lastToken === undefined ||
      !stand.tokens.includes(stand.lastToken) ||
      stand.deadTokens.has(stand.lastToken)
    ) {
      json(response, 401, { message: "Invalid token" });
      return;
    }
    json(response, 200, { host: request.headers.host ?? "", items: [] });
  };

  const { port, servers } = await onBothLoopbacks(() =>
    createServer((request, response) => {
      void answer(request, response);
    })
  );
  return Object.assign(stand, {
    close: async () => {
      await Promise.all(servers.map(closed));
    },
    host: `127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}`,
  });
};
