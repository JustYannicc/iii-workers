// One request to a 1Password Connect server. Node's own client rather than fetch: each request
// takes a connection of its own, so one the server closed while restarting is never reused, and a
// failure can say whether the request may have left this process. No answer body, address or token
// goes into a failure.
import { Buffer } from "node:buffer";
import { request as requestHttp } from "node:http";
import type { IncomingMessage } from "node:http";
import { request as requestHttps } from "node:https";
import type { Socket } from "node:net";

import { Data, Effect } from "effect";

/** More than a listing of tens of thousands of items. */
const MAX_BYTES = 16 * 1024 * 1024;

export interface Reply {
  readonly status: number;
  readonly body: string;
}

/** No whole answer came. `sent`: the request may have reached the server. */
export class NoAnswer extends Data.TaggedError("NoAnswer")<{
  readonly sent: boolean;
}> {}

export interface Request {
  readonly address: URL;
  readonly token: string;
  readonly method: "DELETE" | "GET" | "POST";
  readonly path: string;
  readonly body?: string;
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;

/**
 * The server's address, or undefined for one that may not be used: only an origin, over https, or
 * over http to this machine itself, since plain http carries the token and every value readable.
 */
export const connectServerAddress = (host: string): URL | undefined => {
  const url = URL.parse(host.trim());
  if (url === null || url.href !== `${url.origin}/`) {
    return undefined;
  }
  const allowed =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.test(url.hostname));
  return allowed ? url : undefined;
};

const bodyOf = async (reply: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of reply) {
    // A reply given no encoding is read as buffers.
    if (!Buffer.isBuffer(chunk)) {
      throw new NoAnswer({ sent: true });
    }
    size += chunk.length;
    if (size > MAX_BYTES) {
      throw new NoAnswer({ sent: true });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
};

/**
 * Send it. Every status is an answer, a redirect too: none is followed. It has no time limit of
 * its own; interrupting it closes the connection.
 */
export const exchange = ({
  address,
  body,
  method,
  path,
  token,
}: Request): Effect.Effect<Reply, NoAnswer> =>
  Effect.suspend(() => {
    const headers = {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    };
    let sent = false;
    return Effect.tryPromise({
      catch: () => new NoAnswer({ sent }),
      try: async (signal) => {
        const { promise, reject, resolve } =
          Promise.withResolvers<IncomingMessage>();
        const secure = address.protocol === "https:";
        const outgoing = (secure ? requestHttps : requestHttp)(
          new URL(path, address),
          {
            agent: false,
            headers:
              body === undefined
                ? headers
                : { ...headers, "content-type": "application/json" },
            method,
            signal,
          },
          resolve
        );
        outgoing.once("socket", (socket: Socket) => {
          socket.once(secure ? "secureConnect" : "connect", () => {
            sent = true;
          });
        });
        // Stays on after the answer starts: a late error must not go unhandled.
        outgoing.on("error", reject);
        outgoing.end(body);
        const reply = await promise;
        return { body: await bodyOf(reply), status: reply.statusCode ?? 0 };
      },
    });
  });
