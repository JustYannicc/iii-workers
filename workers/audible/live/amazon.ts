// A stand-in of Amazon's device API, for a proof on a throwaway engine: what connect's Amazon
// device sign-in asks (workers/connect/src/amazon.ts), in the shapes mkb79/Audible reads. The code
// pair, the registration asked with it (401 Unauthorized until the person enters the code, which
// POST /admin/enter-code plays), renewal, and removing the device. It keeps what it registered and
// the tokens it issued, so the Audible stand-in beside it takes those tokens and seals vouchers
// for that device. Nothing here reaches Amazon.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

/** What the stand-in hands out. Fixed, so the proof can look for them where they must not be. */
export const PUBLIC_CODE = "PRF7Q";
export const PRIVATE_CODE = "proof-private-code-0123456789abcdef";
export const REFRESH_TOKEN = "Atnr|proof-refresh-token-0123456789abcdef";
export const ADP_TOKEN = "{enc:proof-adp-token-0123456789abcdef}";
export const PRIVATE_KEY = "proof-device-private-key-0123456789abcdef";
// Shares no eight characters with any token above, or connect takes it for a token echoed back and
// keeps no identity.
export const CUSTOMER_ID = "amzn1.account.STANDINCUSTOMER";
export const CUSTOMER_NAME = "Proof Person";

/**
 * How long an access token lasts, as Amazon says it: AUDIBLE_PROOF_TOKEN_SECONDS, an hour unless
 * set. Just over connect's renew_ahead_seconds makes connect renew it during a proof.
 */
const LIFETIME_SECONDS = Number(
  process.env.AUDIBLE_PROOF_TOKEN_SECONDS ?? "3600"
);

/** The device connect registered: its serial, which connect made up, and its type. */
export interface Registered {
  readonly serial: string;
  readonly type: string;
}

/** What the stand-in has seen and handed out, which the Audible stand-in and the proof read. */
export interface AmazonState {
  /** Whether the person has entered the code at Amazon's page. */
  entered: boolean;
  registered: Registered | undefined;
  /** Access tokens handed out, oldest first; a deregistered device's are dead. */
  readonly tokens: string[];
  readonly dead: Set<string>;
  /** Every request, as `METHOD /path status`. */
  readonly seen: string[];
  /** The bodies /auth/deregister was sent, with whether its token was a live one. */
  readonly deregisters: { body: Json; liveToken: boolean }[];
  renewals: number;
}

export const amazonState = (): AmazonState => ({
  dead: new Set(),
  deregisters: [],
  entered: false,
  registered: undefined,
  renewals: 0,
  seen: [],
  tokens: [],
});

/** Whether Amazon would take this access token, as a request's header carries it, now. */
export const isLive = (
  state: AmazonState,
  header: string | string[] | undefined
) => {
  const token = Array.isArray(header) ? header[0] : header;
  return (
    token !== undefined &&
    state.tokens.includes(token) &&
    !state.dead.has(token)
  );
};

type Json = typeof Schema.Json.Type;

const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const readCodePair = Schema.decodeUnknownSync(
  Schema.Struct({
    code_data: Schema.Struct({
      device_serial: Schema.String,
      device_type: Schema.String,
    }),
  })
);
const readRegistration = Schema.decodeUnknownSync(
  Schema.Struct({
    auth_data: Schema.Struct({
      code_pair: Schema.Struct({ private_code: Schema.String }),
    }),
    registration_data: Schema.Struct({
      device_serial: Schema.String,
      device_type: Schema.String,
    }),
  })
);

const read = async (request: IncomingMessage): Promise<string> => {
  request.setEncoding("utf-8");
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text;
};

const send = (
  state: AmazonState,
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  body: Json
) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  state.seen.push(`${request.method} ${path} ${status}`);
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const issue = (state: AmazonState) => {
  const token = `Atna|proof-access-token-${state.tokens.length + 1}`;
  state.tokens.push(token);
  return token;
};

/** The registration once the code is entered, as Amazon answers it. */
const registration = (state: AmazonState, device: Registered) => ({
  response: {
    success: {
      extensions: {
        customer_info: { name: CUSTOMER_NAME, user_id: CUSTOMER_ID },
        device_info: {
          device_serial_number: device.serial,
          device_type: device.type,
        },
      },
      tokens: {
        bearer: {
          access_token: issue(state),
          expires_in: String(LIFETIME_SECONDS),
          refresh_token: REFRESH_TOKEN,
        },
        mac_dms: { adp_token: ADP_TOKEN, device_private_key: PRIVATE_KEY },
        website_cookies: [{ Name: "session-id", Value: "proof" }],
      },
    },
  },
});

/** Answers one request to the device API, or the proof's own admin requests. */
export const answerAmazon =
  (state: AmazonState) =>
  async (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const text = await read(request);
    const reply = (status: number, body: Json) => {
      send(state, request, response, status, body);
    };
    switch (path) {
      case "/admin/enter-code": {
        // The person signs in at Amazon's page and enters the code the waiting page shows.
        state.entered = true;
        reply(200, { entered: PUBLIC_CODE });
        return;
      }
      case "/admin/state": {
        reply(200, {
          deregisters: state.deregisters,
          entered: state.entered,
          registered:
            state.registered === undefined ? null : { ...state.registered },
          renewals: state.renewals,
          seen: state.seen,
          tokens_issued: state.tokens.length,
        });
        return;
      }
      case "/auth/create/codepair": {
        readCodePair(readJson(text));
        reply(200, {
          expires_in: 600,
          polling_interval_in_seconds: 1,
          private_code: PRIVATE_CODE,
          public_code: PUBLIC_CODE,
        });
        return;
      }
      case "/auth/register": {
        const asked = readRegistration(readJson(text));
        if (asked.auth_data.code_pair.private_code !== PRIVATE_CODE) {
          reply(400, {
            response: { error: { code: "InvalidValue", message: "pair" } },
          });
          return;
        }
        if (!state.entered) {
          reply(401, {
            response: {
              error: { code: "Unauthorized", message: "not entered yet" },
            },
          });
          return;
        }
        const device = {
          serial: asked.registration_data.device_serial,
          type: asked.registration_data.device_type,
        };
        state.registered = device;
        reply(200, registration(state, device));
        return;
      }
      case "/auth/token": {
        const form = Object.fromEntries(new URLSearchParams(text));
        state.renewals += 1;
        if (
          form.source_token !== REFRESH_TOKEN ||
          state.registered === undefined
        ) {
          reply(400, { error: "invalid_grant" });
          return;
        }
        reply(200, {
          access_token: issue(state),
          expires_in: LIFETIME_SECONDS,
          token_type: "bearer",
        });
        return;
      }
      case "/auth/deregister": {
        const token = request.headers["x-amz-access-token"];
        const liveToken = isLive(state, token);
        state.deregisters.push({ body: readJson(text), liveToken });
        if (liveToken) {
          for (const issued of state.tokens) {
            state.dead.add(issued);
          }
          state.registered = undefined;
        }
        reply(liveToken ? 200 : 401, { response: { success: {} } });
        return;
      }
      default: {
        reply(404, { message: `the stand-in has no ${path}` });
      }
    }
  };
