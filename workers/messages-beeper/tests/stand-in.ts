// A stand-in for Beeper Desktop's API, written from @beeper/desktop-api 6.0.0's types: the routes
// this worker uses, two accounts and two chats. Tests answer connect's requests with `route`; run
// on its own it also serves them over HTTP. No real account is involved.
//   node tests/stand-in.ts    serves it on a free port and prints the address and token
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Schema } from "effect";

export const TOKEN = "stand-in-token";

const user = (id: string, fullName: string, isSelf = false) => ({
  fullName,
  id,
  isSelf,
});
const ACCOUNTS = [
  {
    accountID: "whatsapp",
    bridge: { id: "local-whatsapp", provider: "local", type: "whatsapp" },
    network: "WhatsApp",
    status: "connected",
    user: user("me-wa", "Owner", true),
  },
  {
    accountID: "signal",
    bridge: { id: "local-signal", provider: "local", type: "signal" },
    network: "Signal",
    status: "reconnect_required",
    statusText: "Signal wants you to link again",
    user: user("me-signal", "Owner", true),
  },
];
export const ROOM = "!wa-room:beeper.com";
export const SMS = "!sms-room:beeper.com";
export const message = (
  id: string,
  text: string,
  timestamp: string,
  isSender = false
) => ({
  accountID: "whatsapp",
  attachments:
    id === "m2"
      ? [
          {
            fileName: "photo.jpg",
            fileSize: 4,
            mimeType: "image/jpeg",
            srcURL: "mxc://beeper.com/photo",
            type: "img",
          },
        ]
      : [],
  chatID: ROOM,
  id,
  isSender,
  reactions: [{ participantID: "ada", reactionKey: "👍" }],
  senderID: isSender ? "me-wa" : "ada",
  senderName: isSender ? "Owner" : "Ada",
  sortKey: id,
  text,
  timestamp,
  type: "TEXT",
});
const MESSAGES = [
  message("m1", "see you at eight", "2026-12-10T18:00:00.000Z"),
  message("m2", "here is the photo", "2026-12-10T18:05:00.000Z"),
];
const chat = (
  id: string,
  title: string,
  accountID: string,
  network: string,
  lastActivity: string
) => ({
  accountID,
  id,
  lastActivity,
  network,
  participants: { hasMore: false, items: [user("ada", "Ada")], total: 2 },
  preview: MESSAGES[1],
  title,
  type: "single",
  unreadCount: 1,
});
const CHATS = [
  chat(ROOM, "Ada", "whatsapp", "WhatsApp", "2026-12-10T18:05:00.000Z"),
  chat(
    "!sig-room:beeper.com",
    "Grace",
    "signal",
    "Signal",
    "2026-12-09T09:00:00.000Z"
  ),
  // An SMS chat: its bridge declares that it cannot edit.
  {
    ...chat(
      SMS,
      "Lin",
      "gmessages",
      "Google Messages",
      "2026-12-08T09:00:00.000Z"
    ),
    capabilities: { edit: 0, reaction: 2 },
  },
];

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly body: unknown;
}

const queryOf = (url: URL) => {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const all = url.searchParams.getAll(key);
    out[key] = all.length === 1 ? (all[0] ?? "") : all;
  }
  return out;
};

/** What the stand-in answers: JSON, or bytes with their type. */
export type Answer =
  | { readonly status: number; readonly json?: unknown }
  | { readonly status: number; readonly bytes: Buffer; readonly type: string };

const notFound = (reason: string): Answer => ({
  json: { code: "NOT_FOUND", message: reason },
  status: 404,
});
const ok = <A>(json: A): Answer & { readonly json: A } => ({
  json,
  status: 200,
});

/** Messages of one chat: list, send, get, edit, delete, reactions. */
const messageRoute = (
  method: string,
  chatId: string,
  messageId: string | undefined,
  more: string | undefined
): Answer => {
  if (messageId === undefined) {
    return method === "POST"
      ? ok({ chatID: chatId, pendingMessageID: "pending-1" })
      : ok({
          hasMore: true,
          items: MESSAGES,
          newestCursor: "c-new",
          oldestCursor: "c-old",
        });
  }
  if (more !== undefined) {
    return ok({ success: true });
  }
  const one = MESSAGES.find((each) => each.id === messageId);
  if (one === undefined) {
    return notFound("Message not found");
  }
  return method === "GET"
    ? ok(one)
    : ok({ ...one, messageID: one.id, success: true });
};

const chatRoute = (method: string, parts: readonly string[]): Answer => {
  const found = CHATS.find((each) => each.id === parts[3]);
  if (found === undefined) {
    return notFound("Chat not found");
  }
  const sub = parts.at(4);
  if (sub === undefined) {
    return ok(found);
  }
  return sub === "messages"
    ? messageRoute(method, found.id, parts[5], parts[6])
    : ok({ success: true });
};

export const route = (method: string, url: URL): Answer => {
  const path = url.pathname;
  const parts = path.split("/").map(decodeURIComponent);
  switch (path) {
    case "/v1/accounts": {
      return ok(ACCOUNTS);
    }
    case "/v1/chats":
    case "/v1/chats/search": {
      if (method === "POST") {
        return ok({ chatID: "!new-group:beeper.com", status: "created" });
      }
      const ids = url.searchParams.getAll("accountIDs");
      const items = CHATS.filter(
        (each) => ids.length === 0 || ids.includes(each.accountID)
      );
      return ok({
        hasMore: false,
        items,
        newestCursor: null,
        oldestCursor: "c-old",
      });
    }
    case "/v1/chats/start": {
      return ok({ ...CHATS[0], chatID: ROOM, status: "existing" });
    }
    case "/v1/messages/search": {
      const words = url.searchParams.get("query");
      const items = MESSAGES.filter(
        (each) => words === null || each.text.includes(words)
      );
      return ok({
        hasMore: false,
        items,
        newestCursor: null,
        oldestCursor: null,
      });
    }
    case "/v1/assets/upload/base64": {
      return ok({ uploadID: "upload-1" });
    }
    case "/v1/assets/serve": {
      return {
        bytes: Buffer.from([1, 2, 3, 4]),
        status: 200,
        type: "image/jpeg",
      };
    }
    default: {
      if (parts[2] === "accounts" && parts[4] === "contacts") {
        return ok({ items: [user("ada", "Ada")] });
      }
      if (parts[2] === "chats" && parts[3] !== undefined) {
        return chatRoute(method, parts);
      }
      return notFound(`No route ${path}`);
    }
  }
};

const send = (res: ServerResponse, answer: Answer) => {
  if ("bytes" in answer) {
    res.writeHead(answer.status, {
      "content-length": String(answer.bytes.length),
      "content-type": answer.type,
    });
    res.end(answer.bytes);
    return;
  }
  res.writeHead(answer.status, { "content-type": "application/json" });
  res.end(JSON.stringify(answer.json));
};

const UNAUTHORIZED: Answer = {
  json: { code: "UNAUTHORIZED", message: "Invalid access token" },
  status: 401,
};

export const startStandIn = async () => {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString();
      const body: unknown = text === "" ? undefined : JSON.parse(text);
      const method = req.method ?? "";
      seen.push({
        body,
        method,
        path: decodeURIComponent(url.pathname),
        query: queryOf(url),
      });
      send(
        res,
        req.headers.authorization === `Bearer ${TOKEN}`
          ? route(method, url)
          : UNAUTHORIZED
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // Listening on a TCP port, the server's address is that port's.
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return {
    address: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
    seen,
  };
};

if (import.meta.main) {
  const standIn = await startStandIn();
  console.log(JSON.stringify({ address: standIn.address, token: TOKEN }));
}
