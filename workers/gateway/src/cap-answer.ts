import { STATUS_CODES } from "node:http";
import type { ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import type { RefusedAdmission } from "./cap-state.ts";
import { refuseSocket } from "./model-routes.ts";

type Reply = ServerResponse | Duplex;

export const refuse = (
  reply: Reply,
  status: number,
  code: string,
  retryAfter?: number,
  message?: string
) => {
  const type = status === 429 ? "rate_limit_error" : "permission_error";
  const body = JSON.stringify(
    message === undefined
      ? { error: { code } }
      : { type: "error", error: { type, code, message } }
  );
  if ("writeHead" in reply) {
    if (retryAfter !== undefined) {
      reply.setHeader("retry-after", String(retryAfter));
    }
    reply.writeHead(status, {
      "cache-control": "no-store",
      connection: "close",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    });
    reply.end(body);
    return;
  }
  refuseSocket(reply, `${status} ${STATUS_CODES[status]}`, body);
};

export const notAllowed = (
  reply: ServerResponse,
  what: "model" | "path" | "cleanup" | "speech"
) => {
  const uncounted = {
    cleanup: "Voice does not say what a clean-up used",
    speech: "reading a text aloud uses no tokens to count",
  };
  const message =
    what === "cleanup" || what === "speech"
      ? `This key has a daily token or cost limit, and ${uncounted[what]}. Use a key without one.`
      : `This ${what} isn't on this key's list.`;
  refuse(reply, 403, "cap_not_allowed", undefined, message);
};

export const refuseAdmission = (
  reply: ServerResponse,
  result: RefusedAdmission,
  timeZone: string
) => {
  const { status, code, retryAfter } = result;
  if (result.status !== 429) {
    refuse(reply, status, code, retryAfter);
    return;
  }
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(result.resetsAt);
  const why =
    result.limit === "costUsd"
      ? "This key has reached its estimated cost limit for today."
      : `This key's ${result.limit} for today are used up.`;
  refuse(reply, status, code, retryAfter, `${why} It works again at ${time}.`);
};
