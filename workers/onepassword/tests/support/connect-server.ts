// A 1Password Connect server on a loopback port, as connect-api 1.8.5 was seen to answer: ids and
// shapes from 1Password's own OpenAPI file, and a copy of the vault that shows a new item, to a
// read and to a delete, only after it is synced, and a deleted one until then. The lag is counted
// in looks rather than in time, so a slow machine sees the same.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Schema } from "effect";

export const TOKEN = "connect-token-canary";
export const VAULT = "vaultaaaaaaaaaaaaaaaaaaaaaa";
/** What the server writes beside a refusal: nothing of it may be repeated. */
export const SERVER_WORDS = "server-words-canary";

const Posted = Schema.fromJsonString(
  Schema.Struct({
    category: Schema.String,
    fields: Schema.Array(Schema.Record(Schema.String, Schema.String)),
    tags: Schema.Array(Schema.String),
    title: Schema.String,
    vault: Schema.Struct({ id: Schema.String }),
  })
);

/** The vault and the item a path names. */
const AT = /^\/v1\/vaults\/(?<vault>[^/]+)\/items(?:\/(?<id>[^/]+))?$/u;

interface Item {
  readonly id: string;
  readonly item: typeof Posted.Type;
  /** Looks for it still answered from before the last write. */
  behind: number;
  deleted: boolean;
}

/** One request as it arrived. */
export interface Arrived {
  readonly headers: IncomingMessage["headers"];
  readonly method: string;
  readonly path: string;
}

/** What a request may be answered with instead of the usual. */
export type Instead =
  | { readonly status: number; readonly body?: string }
  | "hang"
  | "reset"
  | "cut";

const refuse = (response: ServerResponse, status: number, body?: string) => {
  response.writeHead(status, {
    "content-type": "application/json",
    location: "/v1/elsewhere",
  });
  response.end(body ?? JSON.stringify({ message: SERVER_WORDS, status }));
};

export const connectServer = async (
  options: { readonly behind?: number } = {}
) => {
  const items = new Map<string, Item>();
  const arrived: Arrived[] = [];
  const state = {
    /** Waited for before a request is answered. */
    beforeAnswer: async (_: Arrived): Promise<void> => {
      await Promise.resolve();
    },
    /** How many looks a write takes to show. */
    behind: options.behind ?? 0,
    /** Answers for the next requests, or for every one a method makes. */
    instead: (_: Arrived): Instead | undefined => undefined,
    made: 0,
    token: TOKEN,
  };

  const usual = (
    { method, path }: Arrived,
    body: string,
    response: ServerResponse
  ) => {
    const say = (answer: Schema.Json) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(answer));
    };
    const { id, vault } = AT.exec(path)?.groups ?? {};
    if (path === "/v1/vaults") {
      say([{ id: VAULT, items: items.size, name: "Secrets" }]);
      return;
    }
    if (vault !== VAULT) {
      refuse(response, 403);
      return;
    }
    if (method === "POST") {
      state.made += 1;
      const made = `item${state.made}`;
      items.set(made, {
        behind: state.behind,
        deleted: false,
        id: made,
        item: Schema.decodeUnknownSync(Posted)(body),
      });
      say({ id: made, title: "ignored" });
      return;
    }
    if (id === undefined) {
      say(
        [...items.values()].map((each) => ({
          createdAt: "2026-12-22T08:00:00Z",
          id: each.id,
          tags: each.item.tags,
          title: each.item.title,
          updatedAt: "2026-12-22T08:00:01Z",
          vault: { id: VAULT },
        }))
      );
      return;
    }
    const found = items.get(id);
    const lagging = found !== undefined && found.behind > 0;
    if (lagging) {
      found.behind -= 1;
    }
    // Behind a create it is missing still; behind a delete it is there still.
    if (found === undefined || found.deleted !== lagging) {
      refuse(response, 404);
      return;
    }
    if (method === "DELETE") {
      found.deleted = true;
      found.behind = state.behind;
      response.writeHead(204).end();
      return;
    }
    say({
      category: found.item.category,
      fields: found.item.fields,
      id,
      tags: found.item.tags,
      title: found.item.title,
      vault: { id: VAULT },
    });
  };

  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const body = await text(request);
    const one: Arrived = {
      headers: request.headers,
      method: request.method ?? "",
      path: request.url ?? "",
    };
    arrived.push(one);
    await state.beforeAnswer(one);
    const instead = state.instead(one);
    if (instead === "hang") {
      return;
    }
    if (instead === "reset") {
      request.socket.resetAndDestroy();
      return;
    }
    if (instead === "cut") {
      response.writeHead(200, { "content-length": "1000" });
      response.write('[{"id":', () => {
        request.socket.destroy();
      });
      return;
    }
    if (instead !== undefined) {
      refuse(response, instead.status, instead.body);
      return;
    }
    if (request.headers.authorization !== `Bearer ${state.token}`) {
      refuse(response, 401);
      return;
    }
    usual(one, body, response);
  };
  const server = createServer((request, response) => {
    answer(request, response).catch(() => {
      response.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || Schema.is(Schema.String)(address)) {
    throw new Error("the stand-in has no port");
  }
  return {
    arrived,
    host: `http://127.0.0.1:${address.port}`,
    items,
    state,
    stop: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
};
