// A Unix socket for one service on the engine's own machine, for what no engine function may answer:
// whoever reaches the engine's worker port could call one, under any name. Here the folder's owner,
// group and mode decide who asks. The folder is whoever runs the engine's to make, and to make
// again; connect opens none in a folder others can enter, looks every minute and opens its socket
// anew. Another process of the same user as connect can open it all the same.
import { once } from "node:events";
import { chmodSync, lstatSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";

import { Effect, Option, Schema } from "effect";
import { withLogger } from "evlog/effect";
import type { EvlogLogger } from "iii-effect";

const MOST_BODY = 1024;
/** What a socket's address holds, on macOS; Linux has four more. */
const MOST_PATH = 103;
const MOST_CONNECTIONS = 32;
const PATIENCE_MS = 10_000;
/** How often Node looks for a connection that has used up its time. */
const SWEEP_MS = 5000;
const LOOK_EVERY = "1 minute";

export interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, string>>;
}

/** What is handed out where, and how a question is answered. */
interface Door<R> {
  /** Another door's socket, as its setting has it: never in the same folder, whose group may ask there. */
  readonly apartFrom?: string | undefined;
  /** Never fails, and logs no secret: its wide event is this door's. */
  readonly answer: (
    method: string,
    url: string,
    /** None when it is longer than any question. */
    body: string | undefined
  ) => Effect.Effect<Answer, never, R>;
  readonly event: string;
  /** The socket's path, as the setting has it. Unset: no door. */
  readonly given: string | undefined;
  readonly setting: string;
  /** What is handed out, as the log says it. */
  readonly what: string;
}

/** A request's body, or none when it is longer than any this takes: read to its end all the same. */
const bodyOf = async (request: IncomingMessage) => {
  let text = "";
  for await (const chunk of request.setEncoding("utf-8")) {
    if (text.length <= MOST_BODY) {
      text += String(chunk);
    }
  }
  return text.length > MOST_BODY ? undefined : text;
};

const send = (response: ServerResponse, { body, status }: Answer) => {
  response.writeHead(status, {
    "cache-control": "no-store",
    connection: "close",
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
};

const at = (place: string) => lstatSync(place, { throwIfNoEntry: false });

/** Whether the socket there is this one. A look that fails is a no. */
const isThere = (socket: string, inode: number) => {
  try {
    return at(socket)?.ino === inode;
  } catch {
    return false;
  }
};

/** Takes this socket's name away, never another's. */
const removed = (socket: string, inode: number) => {
  try {
    if (isThere(socket, inode)) {
      rmSync(socket);
    }
  } catch {
    // It stays behind, and the next one goes over it.
  }
};

/** Why no socket can go there now, or nothing. */
const inTheWay = (
  socket: string,
  apartFrom: string | undefined
): string | undefined => {
  if (Buffer.byteLength(socket) > MOST_PATH) {
    return "the socket's path is too long for anybody to connect to it";
  }
  const folder = at(path.dirname(socket));
  if (folder?.isDirectory() !== true) {
    return "the socket's folder is not there";
  }
  // eslint-disable-next-line no-bitwise -- a mode is bits
  if ((folder.mode & 0o007) !== 0) {
    return "anybody on this machine can enter the socket's folder";
  }
  const other =
    apartFrom === undefined ? undefined : at(path.dirname(apartFrom));
  if (other?.ino === folder.ino && other.dev === folder.dev) {
    return "its folder is another socket's: whoever may ask there could ask here";
  }
  return (at(socket)?.isSocket() ?? true)
    ? undefined
    : "something else is where the socket goes";
};

const GONE = "the socket is gone";
const ENDED = "the server on the socket ended";

/** What went wrong, by its code alone: a message holds the path. */
const readCode = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.String })
);

type Answering = (
  method: string,
  url: string,
  body: string | undefined
) => Promise<Answer>;

/**
 * Opens the server under a name of its own and then moves it to the socket's, over one that a killed
 * connect left: so it has its mode before anybody can find it, and closing it (Node removes the name
 * it was opened under) never removes the socket of a connect that came after. Answers its inode, or
 * why there is none.
 */
const opened = async (
  server: Server,
  socket: string,
  apartFrom: string | undefined
) => {
  try {
    const why = inTheWay(socket, apartFrom);
    if (why !== undefined) {
      return { why };
    }
    // Short: a socket's whole path has room for about a hundred letters.
    const own = path.join(path.dirname(socket), `.${process.pid}`);
    rmSync(own, { force: true });
    server.listen(own);
    await once(server, "listening");
    chmodSync(own, 0o660);
    const { ino } = lstatSync(own);
    renameSync(own, socket);
    return { inode: ino };
  } catch (error) {
    const code = Option.match(readCode(error), {
      onNone: () => "",
      onSome: (known) => ` (${known.code})`,
    });
    return { why: `the socket could not be opened${code}` };
  }
};

/** Opens the socket and serves it for as long as it is there. Answers why it is not, or no more. */
const served = Effect.fnUntraced(function* served(
  socket: string,
  { apartFrom, what }: Pick<Door<never>, "apartFrom" | "what">,
  answering: Answering
) {
  const server = createServer(
    { connectionsCheckingInterval: SWEEP_MS },
    (request, response) => {
      const answerOne = async () => {
        const body = await bodyOf(request);
        send(
          response,
          await answering(request.method ?? "", request.url ?? "", body)
        );
      };
      answerOne().catch(() => {
        response.destroy();
      });
    }
  );
  // A server that fails with nobody listening for it would end connect.
  server.on("error", () => {
    server.close();
  });
  server.maxConnections = MOST_CONNECTIONS;
  server.requestTimeout = PATIENCE_MS;
  server.headersTimeout = PATIENCE_MS;
  server.maxRequestsPerSocket = 1;
  const { inode, why } = yield* Effect.acquireRelease(
    Effect.promise(async () => await opened(server, socket, apartFrom)),
    (made) =>
      Effect.sync(() => {
        if (made.inode !== undefined) {
          removed(socket, made.inode);
        }
        server.close();
        server.closeAllConnections();
      })
  );
  if (inode === undefined) {
    return why;
  }
  yield* Effect.logInfo(`${what} is handed out on the socket`);
  yield* Effect.sleep(LOOK_EVERY).pipe(
    Effect.repeat({ while: () => server.listening && isThere(socket, inode) })
  );
  return server.listening ? GONE : ENDED;
});

/** Serves the door for as long as connect runs. What stops it is said, never fatal. */
export const openDoor = <R>({
  answer,
  apartFrom,
  event,
  given,
  setting,
  what,
}: Door<R>) =>
  Effect.gen(function* listening() {
    const socket = (given ?? "").trim();
    if (socket === "") {
      return;
    }
    if (!path.isAbsolute(socket)) {
      yield* Effect.logWarning(
        `${what} is not handed out: ${setting} is not an absolute path`
      );
      return;
    }
    const run = Effect.runPromiseWith(
      yield* Effect.context<Exclude<R, EvlogLogger>>()
    );
    const answering: Answering = async (method, url, body) =>
      await run(answer(method, url, body).pipe(withLogger(event)));
    let said: string | undefined;
    while (true) {
      const why = yield* Effect.scoped(
        served(socket, { apartFrom, what }, answering)
      );
      // Once for each reason, not every minute.
      if (why !== said) {
        yield* Effect.logWarning(`${what} is not handed out: ${why}`);
      }
      // One that was open is said each time it ends.
      said = why === GONE || why === ENDED ? undefined : why;
      if (why !== GONE && why !== ENDED) {
        yield* Effect.sleep(LOOK_EVERY);
      }
    }
  });
