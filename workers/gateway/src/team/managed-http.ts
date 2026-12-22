// The managed worker's identity and administration rows behind its socket
// (contract v3.3). The ordinary Gateway hands these over unchanged; this
// module is the worker's own gate. Per-peer limits, connection caps and the
// failed-verification limit are the ordinary Gateway's; the only limit here
// is row 1's global backstop.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { AccessExchange } from "access/client";
import { handoverRoutes } from "managed-contract/routes";

import type { AdminOutcome } from "./managed-admin.ts";
import {
  frame,
  notFound,
  readBody,
  routeOf,
  send,
  sendData,
  unavailable,
  unknown,
} from "./managed-framing.ts";
import type { Answer, Row } from "./managed-framing.ts";
import {
  deadline,
  deviceStartBackstop,
  exchangeOnce,
  isRelayed,
} from "./managed-relay.ts";
import type { Outcome, Phase } from "./managed-relay.ts";
import { serveTools } from "./managed-tools.ts";
import type { ToolSources } from "./managed-tools.ts";

// The worker's record of one request: row, status, duration and phase. No
// path tail, body, header, identity, account or address.
export interface Observed {
  readonly row: number;
  readonly status: number;
  readonly ms: number;
  readonly phase: Phase;
}

// An administrator row, served through the session gate in managed-admin.ts.
export type AdminRoute = (
  req: IncomingMessage,
  res: ServerResponse,
  row: Row
) => Promise<AdminOutcome>;

export interface ManagedRoutesOptions {
  readonly exchange: AccessExchange;
  readonly tools?: ToolSources | undefined;
  // False once the worker drains or stops: no identity request is relayed.
  readonly serving: () => boolean;
  // The administrator rows served, by path. Any other one answers 404.
  readonly admin?: ReadonlyMap<string, AdminRoute>;
  readonly observe?: (event: Observed) => void;
  readonly now?: () => number;
}

const closed = (phase: Phase): Outcome => ({ answer: notFound, phase });
const framing = (answer: Answer): Outcome => ({ answer, phase: "framing" });

const phaseOf = (status: number): Phase => {
  if (status === 502) {
    return "unknown";
  }
  return status === 503 ? "unavailable" : "refused";
};

const fromAdmin = (outcome: AdminOutcome): Outcome => {
  if ("data" in outcome) {
    return { data: outcome.data, phase: "served" };
  }
  return {
    answer: outcome.answer,
    phase:
      outcome.framing === true ? "framing" : phaseOf(outcome.answer.status),
  };
};

type Serve = (
  req: IncomingMessage,
  res: ServerResponse,
  row: Row | undefined
) => Promise<Outcome>;

const reads = new Set([
  "/access/v1/keys/list",
  "/pool/v1/models/policy",
  "/pool/v1/sign-in/status",
]);

// Writes the outcome, never a thrown error's message, and records it.
const handler =
  (options: ManagedRoutesOptions, now: () => number, serve: Serve) =>
  async (req: IncomingMessage, res: ServerResponse) => {
    const started = now();
    const row = routeOf(req);
    // A per-upload event would distinguish one upload from no activity.
    if (row?.bearer === "tools") {
      await serveTools(req, res, row, options.tools, options.serving);
      return;
    }
    let outcome: Outcome;
    try {
      outcome = await serve(req, res, row);
    } catch {
      // A thrown handler can lose the result after a write.
      outcome =
        row && !reads.has(row.path)
          ? { answer: unknown, phase: "unknown" }
          : { answer: unavailable, phase: "unavailable" };
    }
    if ("data" in outcome) {
      sendData(res, 200, outcome.data);
    } else {
      send(res, outcome.answer);
    }
    options.observe?.({
      row:
        row === undefined
          ? 0
          : handoverRoutes.findIndex((entry) => entry.path === row.path) + 1,
      status: "data" in outcome ? 200 : outcome.answer.status,
      ms: Math.round(now() - started),
      phase: outcome.phase,
    });
  };

// The handlers for every /access/v1/ and /pool/v1/ request the door passes on.
export const managedRoutes = (options: ManagedRoutesOptions) => {
  const now = options.now ?? (() => performance.now());
  const admitStart = deviceStartBackstop(now);
  const admin = async (
    req: IncomingMessage,
    res: ServerResponse,
    row: Row
  ): Promise<Outcome | undefined> => {
    const route = options.admin?.get(row.path);
    return route === undefined
      ? undefined
      : fromAdmin(await route(req, res, row));
  };
  const access: Serve = async (req, res, row) => {
    if (row === undefined || !row.path.startsWith("/access/v1/")) {
      return closed("not_found");
    }
    const served = await admin(req, res, row);
    if (served !== undefined) {
      return served;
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
    if (!options.serving()) {
      return { answer: unavailable, phase: "unavailable" };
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
  const console: Serve = async (req, res, row) => {
    if (row === undefined || !row.path.startsWith("/pool/v1/")) {
      return closed("not_found");
    }
    return (await admin(req, res, row)) ?? closed("not_served");
  };
  return {
    access: handler(options, now, access),
    console: handler(options, now, console),
  };
};
