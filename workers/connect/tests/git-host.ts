// A Git host of this machine in a real one's place, and what Git sends a relay, written by hand.
import { once } from "node:events";
import { createServer, request as send } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Redacted, Option, Schema } from "effect";
import { onTestFinished } from "vitest";

import { openDoor } from "../src/git-relay/door.ts";
import type { Said } from "../src/git-relay/door.ts";
import { loginOf } from "../src/git-relay/login.ts";
import type { Reach } from "../src/git-relay/reach.ts";
import fixture from "./fixtures/relay.json" with { type: "json" };

export { default as fixture } from "./fixtures/relay.json" with { type: "json" };

export const TOKEN = "glpat-made-up-0123456789";
export const BASIC = Buffer.from(`oauth2:${TOKEN}`).toString("base64");
export const REFS_KIND = "application/x-git-upload-pack-advertisement";
export const PACK_KIND = "application/x-git-upload-pack-result";
export const ASK_KIND = "application/x-git-upload-pack-request";
export const HASH = Buffer.from(fixture.open.request.secret_sha256, "hex");
export const SECRET = [fixture.header, fixture.secret] as const;

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

export interface Seen {
  readonly body: string;
  readonly headers: readonly string[];
  readonly method: string;
  readonly url: string;
}

export type Answering = (
  request: IncomingMessage,
  response: ServerResponse
) => void | Promise<void>;

/** Notes what reaches it, and answers as the test says, until `stop`. */
export const hostOf = async (
  answer: Answering = (_request, response) => {
    response.writeHead(200, { "content-type": REFS_KIND });
    response.end("refs");
  }
) => {
  const seen: Seen[] = [];
  const host = { answer };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    const entry = {
      get body() {
        return Buffer.concat(chunks).toString("latin1");
      },
      headers: request.rawHeaders,
      method: request.method ?? "",
      url: request.url ?? "",
    };
    seen.push(entry);
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    response.on("error", () => {
      // The relay went away, which the test looks at from its own side.
    });
    void host.answer(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = () => {
    server.closeAllConnections();
    server.close();
  };
  const { port } = portOf(server.address());
  const asked: string[] = [];
  /** Where a relay would have gone is noted, and it comes here. */
  const reach: Reach = (address, options) => {
    asked.push(address.href);
    return send(
      `http://127.0.0.1:${port}${address.pathname}${address.search}`,
      { ...options, agent: false }
    );
  };
  return { asked, host, reach, seen, stop };
};

/** The same for one test. */
export const gitHost = async (answer?: Answering) => {
  const made = await hostOf(answer);
  onTestFinished(made.stop);
  return made;
};

interface DoorGiven {
  readonly reach: Reach;
  readonly login?: Parameters<typeof openDoor>[0]["login"];
  readonly silenceMs?: number;
}

export const made = Option.getOrThrow(loginOf("oauth2", Redacted.make(TOKEN)));

/** A relay to it, until it is closed. */
export const openTo = async ({
  login = async () => await Promise.resolve(made),
  reach,
  silenceMs = 60_000,
}: DoorGiven) => {
  const said: Said[] = [];
  const door = await openDoor({
    hash: HASH,
    login,
    reach,
    repository: "https://gitlab.example.com/team/engine.git",
    say: (what) => {
      said.push(what);
    },
    silenceMs,
  });
  return { ...door, said };
};

/** The same for one test. */
export const doorTo = async (given: DoorGiven) => {
  const door = await openTo(given);
  onTestFinished(async () => {
    await door.close("closed");
  });
  return door;
};

export interface Came {
  /** The answer came to its end. */
  readonly whole: boolean;
  readonly headers: IncomingMessage["headers"];
  readonly status: number;
  readonly text: string;
}

/** One request to a relay, its headers written one by one, so that one can be there twice or not at all. */
export const asks = async (
  port: number,
  {
    body,
    headers = [SECRET],
    host = `127.0.0.1:${port}`,
    method = "GET",
    path = fixture.refs,
  }: {
    readonly body?: Buffer | string;
    readonly headers?: readonly (readonly [string, string])[];
    readonly host?: string;
    readonly method?: string;
    readonly path?: string;
  } = {}
): Promise<Came> =>
  // oxlint-disable-next-line promise/avoid-new -- one request's end, whichever way it ends
  await new Promise((resolve, reject) => {
    const request = send({
      agent: false,
      headers: [["host", host], ...headers].flat(),
      host: "127.0.0.1",
      method,
      path,
      port,
      setHost: false,
    });
    request.on("error", reject);
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      response.on("error", () => {
        // Its close says that it was not whole.
      });
      response.on("close", () => {
        resolve({
          headers: response.headers,
          status: response.statusCode ?? 0,
          text: Buffer.concat(chunks).toString("latin1"),
          whole: response.complete,
        });
      });
    });
    request.end(body);
  });
