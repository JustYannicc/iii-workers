// The managed worker's identity rows behind its socket (contract v3.3). The
// ordinary Gateway hands these over unchanged; this module is the worker's own
// gate. Per-peer limits, connection caps and the failed-verification limit are
// the ordinary Gateway's; the only limit here is row 1's global backstop.
import type { IncomingMessage, ServerResponse } from "node:http";

import { AccessExchangeError } from "access/client";
import type { AccessExchange, AccessPath } from "access/client";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { handoverRoutes } from "managed-contract/routes";

import { toolUpload } from "./identity.ts";
import type { Answer, Code, Row } from "./managed-framing.ts";
import {
  frame,
  notFound,
  parseObject,
  readBody,
  routeOf,
  send,
  sendData,
  unavailable,
  unknown,
} from "./managed-framing.ts";

export type Phase =
  | "not_found"
  | "framing"
  | "not_served"
  | "backstop"
  | "relayed"
  | "refused"
  | "unavailable"
  | "unknown";

// The worker's record of one request: row, status, duration and phase. No
// path tail, body, header, identity, account or address.
export interface Observed {
  readonly row: number;
  readonly status: number;
  readonly ms: number;
  readonly phase: Phase;
}

// A refusal Access gives, by status and its code, and the fixed code the
// worker answers with (the same one unless a third entry says otherwise).
type Refusals = readonly (
  | readonly [number, Code]
  | readonly [number, string, Code]
)[];

const keyRefusals: Refusals = [
  [400, "invalid_request"],
  [401, "access_denied"],
  [429, "too_many_keys"],
  [429, "rate_limited"],
];

// What each relayed row may answer besides 200, as v3.3 lists it. Any other
// refusal from Access, or one with an unexpected body, is not passed on.
const relayed = new Map<AccessPath, Refusals>([
  [
    "/access/v1/device/start",
    [
      [429, "rate_limited"],
      // Access refuses at its pending-grant cap with a bare 429, whose code
      // defaults to access_denied. To the caller it is a rate limit.
      [429, "access_denied", "rate_limited"],
    ],
  ],
  [
    "/access/v1/device/poll",
    [
      [400, "invalid_request"],
      [400, "authorization_pending"],
      [400, "slow_down"],
      [400, "access_denied"],
      [400, "expired_token"],
    ],
  ],
  ["/access/v1/keys/issue", keyRefusals],
  ["/access/v1/keys/rotate", keyRefusals],
  [
    "/access/v1/logout",
    [
      [400, "invalid_request"],
      [401, "access_denied"],
    ],
  ],
  [
    "/access/v1/admin/start",
    [
      [400, "invalid_request"],
      [429, "rate_limited"],
    ],
  ],
  [
    "/access/v1/admin/complete",
    [
      [400, "invalid_request"],
      [400, "expired_token"],
      [400, "access_denied"],
    ],
  ],
]);
const isRelayed = Schema.is(
  Schema.Literals([
    "/access/v1/device/start",
    "/access/v1/device/poll",
    "/access/v1/keys/issue",
    "/access/v1/keys/rotate",
    "/access/v1/logout",
    "/access/v1/admin/start",
    "/access/v1/admin/complete",
  ])
);

// Row 6. The contract serves it with consumeTools once, then intake; the
// tool usage outcome plugs its acceptor in here. Until then it is refused.
const TOOLS_PATH = "/access/v1/tools";

const BACKSTOP_PER_MINUTE = 120;

// Row 1 is the one row that reaches the identity provider on start. Bound
// it across all peers, whatever the ordinary Gateway's limits are.
export const deviceStartBackstop = (now: () => number) => {
  const starts: number[] = [];
  return () => {
    const at = now();
    while (starts[0] !== undefined && starts[0] <= at - 60_000) {
      starts.shift();
    }
    if (starts.length >= BACKSTOP_PER_MINUTE) {
      return false;
    }
    starts.push(at);
    return true;
  };
};

const decodeError = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String }))
);
// An empty body reads as "", a body that is exactly {error} as its code.
const errorOf = (body: Buffer) => {
  if (body.byteLength === 0) {
    return "";
  }
  const decoded = decodeError(body.toString("utf-8"), {
    onExcessProperty: "error",
  });
  return Option.isSome(decoded) ? decoded.value.error : undefined;
};

const readReply = async (response: Response, cap: number) => {
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.byteLength > cap ? undefined : bytes;
};

type Outcome =
  | { readonly data: Buffer; readonly phase: "relayed" }
  | { readonly answer: Answer; readonly phase: Phase };

// Maps Access's answer onto the row's fixed vocabulary.
export const mapReply = async (
  path: AccessPath,
  row: Row,
  response: Response
): Promise<Outcome> => {
  const body = await readReply(response, row.maxReplyBytes);
  if (body === undefined) {
    return { answer: unknown, phase: "unknown" };
  }
  const { status } = response;
  if (status === 200) {
    return parseObject(body) === undefined
      ? { answer: unknown, phase: "unknown" }
      : { data: body, phase: "relayed" };
  }
  const error = errorOf(body);
  if (status === 503) {
    return { answer: unavailable, phase: "unavailable" };
  }
  if (status === 404 && error === "" && path.startsWith("/access/v1/admin/")) {
    return { answer: notFound, phase: "refused" };
  }
  const allowed = relayed
    .get(path)
    ?.find(([want, code]) => want === status && code === error);
  if (allowed !== undefined) {
    const code = allowed.length === 3 ? allowed[2] : allowed[1];
    return {
      answer:
        status === 429 ? { status, code, retryAfter: 1 } : { status, code },
      phase: "refused",
    };
  }
  return { answer: unknown, phase: "unknown" };
};

const deadline = (res: ServerResponse, ms: number) => {
  const closed = new AbortController();
  res.once("close", () => {
    closed.abort();
  });
  return AbortSignal.any([closed.signal, AbortSignal.timeout(ms)]);
};

const exchangeOnce = async (
  exchange: AccessExchange,
  path: AccessPath,
  row: Row,
  bytes: Buffer,
  session: string | undefined,
  signal: AbortSignal
): Promise<Outcome> => {
  let response: Response;
  try {
    response = await exchange(path, bytes, session, signal);
  } catch (error) {
    // Only an exchange that wrote nothing is safe to try again.
    return error instanceof AccessExchangeError &&
      error.reason === "unavailable"
      ? { answer: unavailable, phase: "unavailable" }
      : { answer: unknown, phase: "unknown" };
  }
  try {
    return await mapReply(path, row, response);
  } catch {
    return { answer: unknown, phase: "unknown" };
  }
};

export interface ManagedAccessOptions {
  readonly exchange: AccessExchange;
  // False once the worker drains or stops: no identity request is relayed.
  readonly serving: () => boolean;
  readonly observe?: (event: Observed) => void;
  readonly now?: () => number;
}

const closed = (phase: Phase): Outcome => ({ answer: notFound, phase });
const framing = (answer: Answer): Outcome => ({ answer, phase: "framing" });

// The handler for every /access/v1/ request the door passes on.
export const managedAccess = (options: ManagedAccessOptions) => {
  const now = options.now ?? (() => performance.now());
  const admitStart = deviceStartBackstop(now);
  const serve = async (
    req: IncomingMessage,
    res: ServerResponse,
    row: Row | undefined
  ): Promise<Outcome> => {
    if (row === undefined || !row.path.startsWith("/access/v1/")) {
      return closed("not_found");
    }
    if (row.path === TOOLS_PATH) {
      // The door starts a tools upload timer for this path; end it here.
      toolUpload(req, res)?.stop();
      return closed("not_served");
    }
    const framed = frame(req, row);
    if (!framed.ok) {
      return framing(framed.answer);
    }
    const { path } = row;
    if (!isRelayed(path)) {
      return closed("not_served");
    }
    if (!options.serving()) {
      return { answer: unavailable, phase: "unavailable" };
    }
    if (path === "/access/v1/device/start" && !admitStart()) {
      return {
        answer: { status: 429, code: "rate_limited", retryAfter: 1 },
        phase: "backstop",
      };
    }
    const signal = deadline(res, row.deadlineMs);
    const body = await readBody(req, row.maxBodyBytes, signal);
    if (!body.ok) {
      return framing({ status: 400, code: "invalid_request" });
    }
    return await exchangeOnce(
      options.exchange,
      path,
      row,
      body.bytes,
      framed.session,
      signal
    );
  };
  return async (req: IncomingMessage, res: ServerResponse) => {
    const started = now();
    const row = routeOf(req);
    let outcome: Outcome;
    try {
      outcome = await serve(req, res, row);
    } catch {
      // Never let a message from a thrown error reach the caller or a log.
      outcome = { answer: unavailable, phase: "unavailable" };
    }
    if ("data" in outcome) {
      sendData(res, 200, outcome.data);
    } else {
      send(res, outcome.answer);
    }
    options.observe?.({
      row: row === undefined ? 0 : handoverRoutes.indexOf(row) + 1,
      status: "data" in outcome ? 200 : outcome.answer.status,
      ms: Math.round(now() - started),
      phase: outcome.phase,
    });
  };
};
