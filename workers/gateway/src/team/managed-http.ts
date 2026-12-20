import type { ServerResponse } from "node:http";

import type { PrivateRequest, Reply } from "../pool-http.ts";
import { managedBearer, readJson } from "./identity.ts";
import type { DoorOptions } from "./transport.ts";

export interface AdminReply extends Reply {
  readonly retryAfterSeconds?: number;
}
export type AdminAction = (request: PrivateRequest) => Promise<AdminReply>;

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

export const adminRoute =
  (login: AdminAction, models: AdminAction): DoorOptions["console"] =>
  async (req, res) => {
    const path = req.url;
    const policy = path === "/pool/v1/models/policy";
    const modelRoute = policy || path === "/pool/v1/models/set-enabled";
    const send = (reply: AdminReply) => {
      respond(res, reply, policy ? 65_536 : 16_384);
    };
    if (
      req.method !== "POST" ||
      (!modelRoute &&
        path !== "/pool/v1/sign-in/start" &&
        path !== "/pool/v1/sign-in/complete")
    ) {
      send(refused(404, "not_found"));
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
      AbortSignal.timeout(modelRoute ? 15_000 : 30_000),
    ]);
    try {
      const parsed = await readJson(req, 4096, signal);
      if ("status" in parsed) {
        send(refused(parsed.status, "invalid_request"));
        return;
      }
      const handler = modelRoute ? models : login;
      const answer = await handler({
        path,
        handle,
        body: parsed.value,
        signal,
      });
      if (!res.destroyed) {
        send(answer);
      }
    } catch {
      if (!res.destroyed) {
        send(unavailable());
      }
    }
  };
