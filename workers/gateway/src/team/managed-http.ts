import type { ServerResponse } from "node:http";

import type { AccessExchange, Principal } from "access/client";
import { handoverRoute } from "managed-contract/routes";

import type { PrivateRequest, Reply } from "../pool-http.ts";
import { recordOutcome } from "./admin-audit.ts";
import type { RecordAdmin } from "./admin-audit.ts";
import type { AdminAccess } from "./admin.ts";
import { boundAccessRoute, managedBearer, readJson } from "./identity.ts";
import type { DoorOptions } from "./transport.ts";
import { verificationFailure } from "./verification.ts";

export interface AdminReply extends Reply {
  readonly retryAfterSeconds?: number;
}
export interface AdminRequest extends PrivateRequest {
  readonly actor?: string;
}
export type AdminAction = (request: AdminRequest) => Promise<AdminReply>;

export const refused = (
  status: number,
  error: string,
  retryAfterSeconds = 1
): AdminReply =>
  status === 503 || status === 429
    ? { status, body: { error }, retryAfterSeconds }
    : { status, body: { error } };

export const unavailable = () => refused(503, "managed_unavailable");

const respond = (res: ServerResponse, reply: AdminReply, limit: number) => {
  const body = JSON.stringify(reply.body);
  if (Buffer.byteLength(body) > limit) {
    respond(res, refused(502, "outcome_unknown"), 16_384);
    return;
  }
  if (reply.retryAfterSeconds !== undefined) {
    res.setHeader("retry-after", reply.retryAfterSeconds);
  }
  res.writeHead(reply.status, {
    connection: "close",
    "cache-control": "no-store",
    "content-type": "application/json",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
};

// Device sessions cannot establish admin authority, even if an older
// verifier sets the admin bit. Require proof of the separate sign-in here
// once Access can supply it. No setting can enable device administration.
const adminAllowed = (_principal: Principal): boolean => false;

export const managedRoutes = (
  access: AdminAccess,
  exchange: AccessExchange,
  login: AdminAction,
  models: AdminAction,
  status: AdminAction,
  record: RecordAdmin
): Pick<DoorOptions, "console" | "access"> => {
  const limited = limitDeviceStarts(exchange);
  const admin: DoorOptions["console"] = async (req, res) => {
    const route = handoverRoute(req.url);
    if (
      req.method !== "POST" ||
      route?.bearer !== "admin" ||
      !route.path.startsWith("/pool/v1/")
    ) {
      respond(res, refused(404, "not_found"), 16_384);
      return;
    }
    const { path, maxBodyBytes } = route;
    const readingStatus = path === "/pool/v1/sign-in/status";
    const policy = path === "/pool/v1/models/policy";
    const modelRoute = policy || path === "/pool/v1/models/set-enabled";
    const send = (reply: AdminReply) => {
      respond(res, reply, route.maxReplyBytes);
    };
    if (Number(req.headers["content-length"]) > maxBodyBytes) {
      send(refused(413, "request_too_large"));
      return;
    }
    const handle = managedBearer(req, true);
    if (handle === undefined || handle === "") {
      send(refused(400, "invalid_request"));
      return;
    }
    const closed = new AbortController();
    res.once("close", () => {
      closed.abort();
    });
    const signal = AbortSignal.any([
      closed.signal,
      AbortSignal.timeout(route.deadlineMs),
    ]);
    try {
      const principal = await verifiedSession(access, handle, signal);
      if ("status" in principal) {
        send(principal);
        return;
      }
      const parsed = await readJson(req, maxBodyBytes, signal);
      const body = "status" in parsed ? null : parsed.value;
      const handler = modelRoute ? models : login;
      let answer = await dispatchAdmin(
        principal,
        readingStatus ? status : handler,
        { path, handle, body, signal, actor: principal.caller },
        "status" in parsed ? parsed.status : undefined
      );
      try {
        await recordOutcome(record, principal.caller, path, body, answer);
      } catch {
        // A successful step may already have changed the account.
        answer = refused(502, "outcome_unknown");
      }
      if (!res.destroyed) {
        send(answer);
      }
    } catch {
      if (!res.destroyed) {
        send(unavailable());
      }
    }
  };

  return {
    console: admin,
    access: async (req, res) => {
      await boundAccessRoute(req, res, limited);
    },
  };
};

const verifiedSession = async (
  access: AdminAccess,
  handle: string,
  signal: AbortSignal
): Promise<Principal | AdminReply> => {
  try {
    return await access.verifySession(handle, signal);
  } catch (error) {
    const { status } = verificationFailure(error);
    if (status === 401 || status === 403) {
      return refused(status, "access_denied");
    }
    return status === 429 ? refused(429, "rate_limited") : unavailable();
  }
};

const dispatchAdmin = async (
  principal: Principal,
  action: AdminAction,
  request: AdminRequest,
  invalid: number | undefined
) => {
  if (!adminAllowed(principal)) {
    return refused(403, "access_denied");
  }
  if (invalid !== undefined) {
    return refused(invalid, "invalid_request");
  }
  if (request.signal.aborted) {
    return unavailable();
  }
  try {
    return await action(request);
  } catch {
    return refused(502, "outcome_unknown");
  }
};

// The Gateway limits individual peers. Bound the aggregate number of
// issuer requests, independent of the number of sockets or peers.
export const limitDeviceStarts = (
  exchange: AccessExchange,
  now: () => number = () => performance.now()
): AccessExchange => {
  const starts: number[] = [];
  return async (path, body, session, signal) => {
    if (path === "/access/v1/device/start") {
      const at = now();
      while (starts[0] !== undefined && starts[0] <= at - 60_000) {
        starts.shift();
      }
      if (starts.length >= 120) {
        return Response.json({ error: "rate_limited" }, { status: 429 });
      }
      starts.push(at);
    }
    return await exchange(path, body, session, signal);
  };
};
