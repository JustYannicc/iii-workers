// One relay's port on this machine: who may come in, and with which of the two requests a fetch is made
// of. The contract is the one iii's github worker has for `github::relay::open`, so whoever fetches
// through that fetches through this: tests/fixtures/relay.json is read by the tests of both.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline, Transform } from "node:stream";

import { Schema } from "effect";

import type { Login } from "./login.ts";
import type { Reach } from "./reach.ts";

const HERE = "127.0.0.1";
const SECRET = "x-iii-relay";
const REFS = "/repository/info/refs?service=git-upload-pack";
const PACK = "/repository/git-upload-pack";
const PROOF = "/proof/";
const NUMBER = /^[0-9a-f]{64}$/u;
const boundTo = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

/** Git uses one connection at a time, and whoever opened the relay one before that. */
const MOST_CONNECTIONS = 4;
const MOST_HEAD = 16 * 1024;
const MOST_HEADERS = 32;
const HEAD_TAKES_MS = 10_000;
/** How often Node looks for a head that takes longer. */
const SWEEP_MS = 2000;
/** Git names every branch and tag it wants, fifty bytes each. */
const MOST_ASKED = 32 * 1024 * 1024;
const CONNECT_TAKES_MS = 15_000;
const FORBIDDEN = 403;
const WRONG = 400;
const NOT_THERE = 404;
const TOO_MUCH = 413;
const NOT_REACHED = 502;

/** What the relay's log is told: never an address, a name or a login. */
export type Said =
  | { readonly _tag: "turned_away" }
  | { readonly _tag: "answered"; readonly what: What; readonly status: number }
  | { readonly _tag: "not_reached"; readonly what: What }
  | { readonly _tag: "login_in_answer" };
type What = "branches and tags" | "commits";

export type Ended = "closed" | "silence" | "account" | "server";

interface Options {
  /** SHA-256 of the secret, which connect never gets to know. */
  readonly hash: Buffer;
  /** The account's login as it is now; none when it may not be used any more. */
  readonly login: () => Promise<Login | undefined>;
  readonly reach: Reach;
  /** https://<host>/<path>.git */
  readonly repository: string;
  readonly say: (said: Said) => void;
  readonly silenceMs: number;
}

export interface Door {
  readonly port: number;
  /** Once it settles, nothing listens and no connection is left. */
  readonly close: (why: Ended) => Promise<void>;
  readonly ended: Promise<Ended>;
}

type Head = ReadonlyMap<string, readonly string[]>;

/** Every header as it came, one given twice included: Node's own record drops or joins those. */
const headOf = ({ rawHeaders }: IncomingMessage): Head => {
  const head = new Map<string, string[]>();
  for (let at = 0; at + 1 < rawHeaders.length; at += 2) {
    const name = (rawHeaders[at] ?? "").toLowerCase();
    head.set(name, [...(head.get(name) ?? []), rawHeaders[at + 1] ?? ""]);
  }
  return head;
};

/** The value of a header that is there once. */
const one = (head: Head, name: string) => {
  const values = head.get(name);
  return values?.length === 1 ? values[0] : undefined;
};

/**
 * That this relay is the one opened for this secret, at this very address: nobody has to send the secret
 * to find out.
 */
export const proofOf = (hash: Buffer, host: string, number: string) =>
  createHmac("sha256", hash)
    .update(`iii relay\n${host}\n${number}`)
    .digest("hex");

const says = (response: ServerResponse, status: number, words: string) => {
  response.writeHead(status, {
    "cache-control": "no-store",
    connection: "close",
    "content-type": "text/plain",
  });
  response.end(words);
};

interface Asked {
  readonly headers: Readonly<Record<string, string>>;
  /** What the host answers with, and nothing else is passed on. */
  readonly kind: string;
  readonly method: "GET" | "POST";
  readonly rest: string;
  readonly what: What;
}

const VERSIONS = new Set(["version=1", "version=2"]);

/** What to ask the host, or the status and words of why not. Its path is one of the two by now. */
const askedOf = (
  method: string | undefined,
  head: Head
): Asked | readonly [number, string] => {
  const headers: Record<string, string> = {};
  if (head.has("git-protocol")) {
    const version = one(head, "git-protocol") ?? "";
    if (!VERSIONS.has(version)) {
      return [WRONG, "Not this version of Git's protocol."];
    }
    headers["git-protocol"] = version;
  }
  const length = head.has("content-length")
    ? Number(one(head, "content-length") ?? Number.NaN)
    : undefined;
  if (method === "GET") {
    const isEmpty = (length ?? 0) === 0 && !head.has("transfer-encoding");
    return isEmpty
      ? {
          headers,
          kind: "application/x-git-upload-pack-advertisement",
          method,
          rest: "/info/refs?service=git-upload-pack",
          what: "branches and tags",
        }
      : [WRONG, "This request has no body."];
  }
  if (one(head, "content-type") !== "application/x-git-upload-pack-request") {
    return [WRONG, "That is not what Git sends."];
  }
  if (head.has("content-encoding")) {
    if (one(head, "content-encoding") !== "gzip") {
      return [WRONG, "That is not how Git packs it."];
    }
    headers["content-encoding"] = "gzip";
  }
  if (length !== undefined) {
    if (!Number.isSafeInteger(length)) {
      return [WRONG, "That is no length."];
    }
    if (length > MOST_ASKED) {
      return [TOO_MUCH, "That is too much."];
    }
    headers["content-length"] = String(length);
  }
  headers["content-type"] = "application/x-git-upload-pack-request";
  return {
    headers,
    kind: "application/x-git-upload-pack-result",
    method: "POST",
    rest: "/git-upload-pack",
    what: "commits",
  };
};

/** Why an answer of this status is not passed on. Git would ask the person's own helpers after a 401. */
const refusalOf = (status: number): readonly [number, string] | undefined => {
  switch (status) {
    case 200: {
      return undefined;
    }
    case 401:
    case 403: {
      return [
        FORBIDDEN,
        "The Git host does not let this account read the repository.",
      ];
    }
    case 404:
    case 410: {
      return [
        NOT_THERE,
        "The Git host has no such repository, or not for this account.",
      ];
    }
    case 429: {
      return [429, "The Git host asks to wait."];
    }
    // Another place, too: that is not followed, and not told.
    default: {
      return [NOT_REACHED, "The Git host did not answer as it should."];
    }
  }
};

/** What Git asks on its way to the host: counted, and heard. */
const counted = (heard: () => void) => {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, told) {
      heard();
      bytes += chunk.length;
      told(bytes > MOST_ASKED ? new Error("too much") : null, chunk);
    },
  });
};

/** The host's answer on its way to Git, a piece at a time. One with the login in it ends there. */
const sieve = (login: Login, heard: () => void, found: () => void) => {
  /** The end of the last piece, which could be the start of the login. */
  let held = Buffer.alloc(0);
  return new Transform({
    flush(told) {
      told(null, held);
    },
    transform(chunk: Buffer, _encoding, told) {
      heard();
      const bytes = held.length === 0 ? chunk : Buffer.concat([held, chunk]);
      if (login.isIn(bytes)) {
        found();
        told(new Error("the login was in the answer"));
        return;
      }
      const safe = bytes.length - login.mayStartIn(bytes);
      held = Buffer.from(bytes.subarray(safe));
      told(null, bytes.subarray(0, safe));
    },
  });
};

/** Why it failed is nobody's to know: the words would hold the address. */
const quietly = () => {
  // Every end of a stream that matters is told to its pipeline.
};

/**
 * Opens a port on this machine. Nothing that comes in or back can throw past it: an answer that cannot
 * be given ends its own connection, and no other.
 */
export const openDoor = async ({
  hash,
  login,
  reach,
  repository,
  say,
  silenceMs,
}: Options): Promise<Door> => {
  const stopping = new AbortController();
  const { promise: ended, resolve: end } = Promise.withResolvers<Ended>();
  let last = Date.now();
  let isTurnedAway = false;
  const heard = () => {
    last = Date.now();
  };
  const server = createServer({
    connectionsCheckingInterval: SWEEP_MS,
    headersTimeout: HEAD_TAKES_MS,
    maxHeaderSize: MOST_HEAD,
    // A fetch may take long: what ends a request is silence.
    requestTimeout: 0,
  });
  server.maxConnections = MOST_CONNECTIONS;
  server.maxRequestsPerSocket = 1;

  let closing: Promise<void> | undefined;
  const close = async (why: Ended) => {
    closing ??= (async () => {
      clearInterval(watching);
      stopping.abort();
      const gone = once(server, "close");
      server.close();
      server.closeAllConnections();
      await gone;
      end(why);
    })();
    await closing;
  };
  // Not kept waiting for: connect may end while a relay is open.
  const watching = setInterval(
    () => {
      if (Date.now() - last >= silenceMs) {
        void close("silence");
      }
    },
    Math.min(1000, silenceMs)
  ).unref();

  const passOn = (
    came: IncomingMessage,
    response: ServerResponse,
    asked: Asked,
    used: Login
  ) => {
    heard();
    const status = came.statusCode ?? 0;
    say({ _tag: "answered", status, what: asked.what });
    const refuse = ([told, words]: readonly [number, string]) => {
      came.destroy();
      says(response, told, words);
    };
    const odd = [
      NOT_REACHED,
      "The Git host did not answer as it should.",
    ] as const;
    if (used.isIn(Buffer.from(came.rawHeaders.join("\n"), "latin1"))) {
      say({ _tag: "login_in_answer" });
      refuse(odd);
      return;
    }
    const head = headOf(came);
    const refusal = refusalOf(status);
    if (refusal !== undefined) {
      refuse(refusal);
      return;
    }
    if (
      one(head, "content-type") !== asked.kind ||
      head.has("content-encoding")
    ) {
      refuse(odd);
      return;
    }
    // Of the host's headers none goes on.
    response.writeHead(200, {
      "cache-control": "no-store",
      connection: "close",
      "content-type": asked.kind,
    });
    const found = () => {
      say({ _tag: "login_in_answer" });
    };
    // One that breaks off ends Git's connection before its end, which Git takes for what it is.
    pipeline(came, sieve(used, heard, found), response, quietly);
  };

  const ask = (
    request: IncomingMessage,
    response: ServerResponse,
    asked: Asked,
    used: Login
  ) => {
    const { headers, kind, method, rest, what } = asked;
    const sent = reach(new URL(`${repository}${rest}`), {
      headers: {
        ...headers,
        accept: kind,
        authorization: used.header(),
        // Hosts answer Git's requests to what calls itself so.
        "user-agent": "git/iii-connect",
      },
      method,
      signal: stopping.signal,
    });
    let isAnswered = false;
    const failed = () => {
      // An answer that broke off is its pipeline's to end.
      if (!isAnswered) {
        isAnswered = true;
        say({ _tag: "not_reached", what });
        says(response, NOT_REACHED, "The Git host could not be reached.");
      }
    };
    // For as long as the request lives: one that fails with nobody listening would end connect.
    sent.on("error", failed);
    const tooLong = setTimeout(() => {
      sent.destroy(new Error("not connected in time"));
    }, CONNECT_TAKES_MS).unref();
    const connected = () => {
      clearTimeout(tooLong);
    };
    sent.once("socket", (socket) => {
      socket.once("secureConnect", connected).once("connect", () => {
        if (!("encrypted" in socket)) {
          connected();
        }
      });
    });
    sent.once("close", () => {
      clearTimeout(tooLong);
    });
    sent.once("response", (came) => {
      clearTimeout(tooLong);
      came.on("error", quietly);
      if (isAnswered) {
        came.destroy();
        return;
      }
      isAnswered = true;
      passOn(came, response, asked, used);
    });
    // Git went away: the host need not go on.
    response.once("close", () => {
      sent.destroy();
    });
    if (method === "GET") {
      sent.end();
    } else {
      // Not a pipeline, which would end Git's connection before it is told what went wrong.
      const counting = counted(heard);
      counting.on("error", () => {
        if (!isAnswered) {
          isAnswered = true;
          says(response, TOO_MUCH, "That is too much.");
        }
        sent.destroy();
      });
      request.pipe(counting).pipe(sent);
    }
  };

  const answer = async (
    host: string,
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    const head = headOf(request);
    const turnAway = () => {
      // Once: they could come for ever.
      if (!isTurnedAway) {
        isTurnedAway = true;
        say({ _tag: "turned_away" });
      }
      says(response, FORBIDDEN, "This is not for you.");
    };
    // A web page can reach this port too, by another name of this machine as well.
    if (
      request.rawHeaders.length > MOST_HEADERS * 2 ||
      one(head, "host") !== host ||
      head.has("origin")
    ) {
      turnAway();
      return;
    }
    const target = request.url ?? "";
    if (request.method === "GET" && target.startsWith(PROOF)) {
      const number = target.slice(PROOF.length);
      if (NUMBER.test(number)) {
        says(response, 200, proofOf(hash, host, number));
      } else {
        says(response, WRONG, "That is no number.");
      }
      return;
    }
    const given = createHash("sha256")
      .update(one(head, SECRET) ?? "", "latin1")
      .digest();
    if (!timingSafeEqual(given, hash)) {
      turnAway();
      return;
    }
    const isAsked =
      (request.method === "GET" && target === REFS) ||
      (request.method === "POST" && target === PACK);
    if (!isAsked) {
      says(response, NOT_THERE, "Only one repository can be fetched here.");
      return;
    }
    heard();
    const asked = askedOf(request.method, head);
    if (!("kind" in asked)) {
      says(response, ...asked);
      return;
    }
    const used = await login();
    if (stopping.signal.aborted) {
      return;
    }
    if (used === undefined) {
      says(response, FORBIDDEN, "This account is not connected any more.");
      return;
    }
    ask(request, response, asked, used);
  };

  // A server that fails with nobody listening for it would end connect.
  server.on("error", () => {
    void close("server");
  });
  server.listen(0, HERE);
  await once(server, "listening");
  const { port } = boundTo(server.address());
  server.on("request", (request, response) => {
    request.on("error", quietly);
    response.on("error", quietly);
    answer(`${HERE}:${port}`, request, response).catch(() => {
      response.destroy();
    });
  });
  return { close, ended, port };
};
