import { Agent, request } from "node:http";
import type { ClientRequestArgs, IncomingMessage } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";

import type { Generation } from "iii-effect-adapters/generation";

import { challengeFor, challengeHeader, confirms } from "./ready.ts";

export class AccessExchangeError extends Error {
  override readonly name = "AccessExchangeError";
  readonly reason: "unavailable" | "outcome_unknown";
  constructor(reason: "unavailable" | "outcome_unknown") {
    super("Access exchange failed");
    this.reason = reason;
  }
}

export const isAccessOutcomeUnknown = <E>(
  failure: E
): failure is E &
  AccessExchangeError & { readonly reason: "outcome_unknown" } =>
  failure instanceof AccessExchangeError &&
  failure.reason === "outcome_unknown";

interface Operation {
  readonly onUnsent?: (() => void) | undefined;
  readonly fresh?: (() => boolean) | undefined;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly key: string | undefined;
  readonly body: Uint8Array | undefined;
}

const unavailable = () => new AccessExchangeError("unavailable");
const host = "127.0.0.1";

// A fresh agent per exchange. Node can discard an idle socket at any time.
// Refuse its replacement even if the first socket closed without warning.
const connection = (port: number) => {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  let socket: Socket | undefined;
  agent.createConnection = (_, done) => {
    if (socket) {
      done?.(unavailable(), socket);
      return;
    }
    socket = connect({ host, port });
    return socket;
  };
  return { agent, socket: () => socket };
};

const read = async (reply: IncomingMessage, probe: boolean) => {
  const status = reply.statusCode;
  if (
    status === undefined ||
    status < 200 ||
    (status >= 300 && status < 400) ||
    reply.headersDistinct["content-type"]?.length !== 1 ||
    !/^application\/json(?:;|$)/iu.test(reply.headers["content-type"] ?? "") ||
    (probe && (status !== 200 || reply.headers["cache-control"] !== "no-store"))
  ) {
    throw unavailable();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of reply) {
    if (!Buffer.isBuffer(chunk)) {
      throw unavailable();
    }
    size += chunk.length;
    if (size > 16_384) {
      throw unavailable();
    }
    chunks.push(chunk);
  }
  if (!reply.complete) {
    throw unavailable();
  }
  // Preserve a leading byte order mark in error replies for exact matching.
  const body = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: status >= 400,
  }).decode(Buffer.concat(chunks));
  return { body, status };
};

const deadline = (ms: number, signal?: AbortSignal) => {
  const timer = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timer]) : timer;
};

const open = (options: ClientRequestArgs) => {
  const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>();
  const req = request(options, resolve);
  req.on("error", reject);
  req.once("close", () => {
    reject(unavailable());
  });
  return { req, response: promise };
};

export const transport = async (
  port: number,
  token: Generation,
  signal?: AbortSignal,
  operation?: Operation
): Promise<Response> => {
  const start = performance.now();
  const channel = connection(port);
  let sent = false;
  let pending: ReturnType<typeof request> | undefined;
  try {
    const abort = deadline(5000, signal);
    const probe = deadline(1000, abort);
    const expected = challengeFor(token, port);
    if (!expected || probe.aborted) {
      throw unavailable();
    }
    const get = open({
      agent: channel.agent,
      host,
      port,
      path: "/internal/ready",
      method: "GET",
      signal: probe,
      headers: {
        [challengeHeader]: expected.challenge,
        "cache-control": "no-store",
      },
    });
    get.req.end();
    const answer = await get.response;
    const verified = answer.socket;
    const result = await read(answer, true);
    if (
      !confirms(result.body, expected.proof) ||
      probe.aborted ||
      performance.now() - start >= 1000 ||
      verified !== channel.socket()
    ) {
      throw unavailable();
    }
    if (!operation) {
      return new Response(null);
    }
    const { req, response } = open({
      agent: channel.agent,
      host,
      port,
      path: operation.path,
      method: operation.method,
      signal: abort,
    });
    pending = req;
    req.once("socket", (socket) => {
      if (
        operation.fresh?.() === false ||
        socket !== verified ||
        socket.destroyed ||
        !socket.writable ||
        socket.readableEnded ||
        probe.aborted ||
        performance.now() - start >= 1000
      ) {
        req.destroy(unavailable());
        return;
      }
      req.setHeader("content-type", "application/json");
      req.setHeader("cache-control", "no-store");
      if (operation.key !== undefined) {
        req.setHeader("authorization", `Bearer ${operation.key}`);
      }
      sent = true;
      req.end(operation.body);
    });
    const { status, body } = await read(await response, false);
    if (abort.aborted || performance.now() - start >= 5000) {
      throw unavailable();
    }
    return new Response(body, {
      status,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
    });
  } catch {
    // An in-flight request waiting for its socket is not proof. Either the
    // probe failed or the request was destroyed before req.end was attempted.
    if (!sent && (!pending || pending.destroyed)) {
      operation?.onUnsent?.();
    }
    throw new AccessExchangeError(
      sent && operation?.method === "POST" ? "outcome_unknown" : "unavailable"
    );
  } finally {
    channel.agent.destroy();
  }
};
