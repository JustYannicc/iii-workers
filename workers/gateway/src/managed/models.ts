import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { Transform } from "node:stream";
import type { Duplex } from "node:stream";

import { inferenceKey } from "../inference-key.ts";
import type { KeyPlaces } from "../key-places.ts";
import { refuseSocket } from "../model-routes.ts";
import { ownLimitHeader, refusedHeader, tooMany } from "../queue-share.ts";
import type { QueueShare, Visit } from "../queue-share.ts";
import { passOn } from "../relay-headers.ts";
import { bodyLimit } from "../request-body.ts";
import { takeIn } from "../take-in.ts";
import { framingOf } from "../upstream-request.ts";
import {
  open,
  refuse,
  refusedShare,
  retrySeconds,
  send,
  unavailable,
  unconfirmed,
} from "./exchange.ts";
import type { Target } from "./exchange.ts";
import type { Connection } from "./transport.ts";

type Client =
  | { readonly kind: "http"; readonly res: ServerResponse }
  | {
      readonly kind: "ws";
      readonly socket: Duplex;
      readonly head: Buffer;
      readonly report: (status: number) => void;
    };

// The private sidecar's routing and preflight fields belong on neither
// side of the public HTTP or WebSocket handover.
const publicHeaders = (raw: string[], extra: string[] = []) => {
  const fields: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    if (!name.toLowerCase().startsWith("x-pool-")) {
      fields.push(name, raw[i + 1] ?? "");
    }
  }
  return passOn(fields, extra);
};

const responseHead = (answer: IncomingMessage, extra: string[]) => {
  const fields = publicHeaders(answer.rawHeaders, extra);
  const lines = [`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage ?? ""}`];
  for (let i = 0; i < fields.length; i += 2) {
    lines.push(`${fields[i]}: ${fields[i + 1]}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
};

const upgrade = ["Connection", "Upgrade", "Upgrade", "websocket"];
const close = ["Connection", "close"];

// A request whose content takes longer than this to arrive waits for nothing yet,
// so meanwhile it takes no place in the queue from anybody.
const promptMs = 1000;

const upload = (
  req: IncomingMessage,
  outgoing: ClientRequest,
  visit: Visit | undefined,
  oversized: () => void
) => {
  const slow = setTimeout(() => {
    visit?.pause();
  }, promptMs);
  req.once("end", () => {
    clearTimeout(slow);
    // Without a free place it goes on all the same: the writer decides, and only
    // the writer counts whom it refuses.
    visit?.wait();
  });
  let bytes = 0;
  const limited = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > bodyLimit) {
        oversized();
        done();
        return;
      }
      done(null, chunk);
    },
  });
  outgoing.once("close", () => {
    clearTimeout(slow);
    req.unpipe(limited);
    limited.destroy();
  });
  req.pipe(limited).pipe(outgoing);
};

// A new connection costs both sides a check of who is there, so a key with too
// many requests is refused before that. Not one byte of the request went anywhere.
const enter = (
  req: IncomingMessage,
  client: Client,
  share: QueueShare,
  places: KeyPlaces
) => {
  // Reading the list of models takes no place in the queue.
  const key =
    client.kind === "http" && req.method !== "POST"
      ? undefined
      : inferenceKey(req);
  if (key === undefined) {
    return { refused: 0 };
  }
  const place = places.enter(key, client.kind === "ws");
  if (place.refused) {
    return { refused: 0, wait: place.retryAfterSeconds };
  }
  const visit = share.arrive(key);
  if (visit?.wait() !== true) {
    visit?.leave();
    place.turnAway();
    return { refused: 0, wait: tooMany.retryAfterSeconds };
  }
  return { place, refused: place.before, visit };
};

const refuseShare = async (
  req: IncomingMessage,
  client: Client,
  seconds: number
) => {
  if (client.kind === "http") {
    await takeIn(req);
    refuse(client.res, tooMany.status, refusedShare, seconds);
    return;
  }
  client.report(tooMany.status);
  refuseSocket(client.socket, "429 Too Many Requests", refusedShare, seconds);
};

// No personal relay helpers here that inspect, copy or account for a turn.
export const models = async (
  req: IncomingMessage,
  client: Client,
  target: Target,
  share: QueueShare,
  places: KeyPlaces
) => {
  const websocket = client.kind === "ws";
  const downstream = websocket ? client.socket : client.res;
  const framing = framingOf(req);
  if (client.kind === "http") {
    if ("refused" in framing) {
      refuse(client.res, framing.status);
      return;
    }
    if (framing.body === "length" && framing.length > bodyLimit) {
      refuse(client.res, 413);
      return;
    }
  } else {
    client.socket.pause();
  }
  const { place, refused, visit, wait } = enter(req, client, share, places);
  if (wait !== undefined) {
    await refuseShare(req, client, wait);
    return;
  }
  const stop = new AbortController();
  let outgoing: ClientRequest | undefined;
  let stream: Connection | undefined;
  let committed = false;
  let idle: NodeJS.Timeout | undefined;
  const finish = () => {
    if (stop.signal.aborted) {
      return;
    }
    target.cutoff?.removeEventListener("abort", cut);
    stop.abort();
    visit?.leave();
    place?.end();
    clearTimeout(handshaking);
    clearTimeout(total);
    clearTimeout(idle);
    outgoing?.destroy();
    stream?.destroy();
  };
  const cut = () => {
    if (stop.signal.aborted) {
      return;
    }
    // A fresh socket starts at zero. Even discovery and an upgrade can
    // spend a key validation before the worker sends headers.
    const uncertain = stream !== undefined && stream.bytesWritten !== 0;
    finish();
    if (committed) {
      downstream.destroy();
    } else if (client.kind === "http") {
      if (uncertain) {
        refuse(client.res, 502);
      } else {
        refuse(client.res, 503, unavailable);
      }
    } else if (uncertain) {
      client.report(502);
      client.socket.end(
        `HTTP/1.1 502 Bad Gateway\r\nX-Should-Retry: false\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(unconfirmed)}\r\n\r\n${unconfirmed}`
      );
    } else {
      client.report(503);
      client.socket.end(
        `HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: ${retrySeconds}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(unavailable)}\r\n\r\n${unavailable}`
      );
    }
  };
  // WebSocket setup includes the worker’s 101 or HTTP refusal.
  const handshaking = websocket ? setTimeout(cut, target.connectMs) : undefined;
  const total = setTimeout(cut, target.totalMs);
  const touch = () => {
    if (idle) {
      idle.refresh();
    } else {
      idle = setTimeout(cut, target.idleMs);
    }
  };
  target.cutoff?.addEventListener("abort", cut, { once: true });
  downstream.once("close", finish);
  downstream.on("error", finish);
  if (client.kind === "ws") {
    client.socket.once("end", finish);
  }
  try {
    stream = await open(target, stop.signal);
    if (stop.signal.aborted || downstream.destroyed) {
      stream.destroy();
      finish();
      return;
    }
    const headers = publicHeaders(req.rawHeaders, [
      "Host",
      "localhost",
      ...(websocket ? upgrade : close),
      ...(refused > 0 ? [refusedHeader, String(refused)] : []),
    ]);
    outgoing = send(stream, req, headers);
    outgoing.on("error", cut);
    // The writer let this one through. The answer itself can take long. A
    // `100 Continue` only asks for the content and says nothing about that.
    outgoing.on("information", ({ statusCode }) => {
      if (statusCode === 102) {
        visit?.leave();
        place?.admitted();
      }
    });
    outgoing.once("upgrade", (answer, socket, head) => {
      clearTimeout(handshaking);
      if (
        client.kind !== "ws" ||
        answer.statusCode !== 101 ||
        answer.headers.upgrade?.toLowerCase() !== "websocket" ||
        stop.signal.aborted
      ) {
        socket.destroy();
        cut();
        return;
      }
      committed = true;
      visit?.leave();
      // What runs on it is the writer's to count, turn by turn.
      place?.end();
      client.report(101);
      touch();
      client.socket.write(responseHead(answer, upgrade), "latin1");
      if (head.length) {
        client.socket.write(head);
      }
      if (client.head.length) {
        socket.write(client.head);
      }
      socket.on("error", cut);
      socket.once("close", cut);
      socket.on("data", touch);
      client.socket.on("data", touch);
      socket.pipe(client.socket);
      client.socket.pipe(socket);
      client.socket.resume();
    });
    outgoing.once("response", (answer) => {
      clearTimeout(handshaking);
      if (stop.signal.aborted) {
        answer.destroy();
        return;
      }
      committed = true;
      visit?.leave();
      const own = Number(answer.headers[ownLimitHeader]);
      if (own > 0) {
        place?.tooMany(own);
      }
      touch();
      answer.on("error", cut);
      answer.on("data", touch);
      if (client.kind === "http") {
        client.res.sendDate = false;
        client.res.writeHead(
          answer.statusCode ?? 502,
          publicHeaders(answer.rawHeaders)
        );
        answer.pipe(client.res);
      } else {
        client.report(answer.statusCode ?? 502);
        client.socket.write(responseHead(answer, close), "latin1");
        answer.pipe(client.socket);
      }
    });
    if (websocket || req.method === "GET") {
      outgoing.end();
    } else {
      upload(req, outgoing, visit, () => {
        finish();
        downstream.destroy();
      });
    }
  } catch {
    cut();
  }
};
