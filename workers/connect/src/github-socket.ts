// Where a service on the engine's own machine asks for the GitHub login a person made with gh
// (github-sign-in.ts): a Unix socket in a folder only that service and connect can enter
// (CONNECT_GITHUB_SOCKET). It is no engine function, since whoever reaches the engine's worker port
// could call one: here the folder's owner, group and mode decide. The folder is whoever runs the
// engine's to make, and to make again; connect looks every minute and opens its socket in it anew.
//
//   POST /token {"right": "read|push|pulls|gh-read"} -> 200 {"token"}
//   refused -> {"error"}: bad-request 400, sign-in-again 409, not-connected 503, github 502
//   (connect cannot give it, and its log says why)
//
// The login may do everything the person can, whatever right is named: the right is for the log, and
// the service that asks is the one that keeps to it. It is handed out on the terms of the declared
// copy, for the account that copy is for.
import { once } from "node:events";
import { chmodSync, lstatSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";

import { Effect, Option, Redacted, Schema } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger, sayOnChange } from "iii-effect";

import { accountsOf, defaultOf, suiteOf } from "./accounts.ts";
import { isGitHubCli } from "./contracts.ts";
import { accountsFor } from "./declared-copies.ts";
import { acceptedEntries, Declared } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
import { freshToken } from "./deliver.ts";

const MOST_BODY = 1024;
/** What a socket's address holds, on macOS; Linux has four more. */
const MOST_PATH = 103;
const MOST_CONNECTIONS = 32;
const PATIENCE_MS = 10_000;
/** How often Node looks for a connection that has used up its time. */
const SWEEP_MS = 5000;
const LOOK_EVERY = "1 minute";

const STATUS = {
  "bad-request": 400,
  github: 502,
  "not-connected": 503,
  "sign-in-again": 409,
} as const;

const Asked = Schema.fromJsonString(
  Schema.Struct({
    right: Schema.Literals(["read", "push", "pulls", "gh-read"]),
  })
);
const readAsked = Schema.decodeUnknownOption(Asked, {
  onExcessProperty: "error",
});

interface Answer {
  readonly status: number;
  readonly body:
    | { readonly error: keyof typeof STATUS }
    | { readonly token: string };
}

const refused = (error: keyof typeof STATUS): Answer => ({
  body: { error },
  status: STATUS[error],
});

/** What connect's log says works or fails, once for each change: agents ask again and again. */
const HANDING_OUT = "handing out the GitHub login";

/** Connect cannot say whose login it would be: why, for its log. Whoever runs the server sees to it. */
class NotKnown extends Schema.TaggedError<NotKnown>()("NotKnown", {
  why: Schema.String,
}) {}

/** The accepted entry that signs in with gh, and where its copy goes. */
const declaredCopy = Effect.fnUntraced(function* declaredCopy() {
  const { entries, file, outcomes } = yield* Declared;
  const meant = entries.filter(
    ({ entry }) => entry !== undefined && isGitHubCli(entry.description)
  );
  const accepted = (yield* acceptedEntries()).find(
    ({ handover, index }) =>
      handover !== undefined && meant.some((each) => each.index === index)
  );
  if (accepted?.handover !== undefined) {
    const { entry, handover } = accepted;
    return { handover, service: entry.description };
  }
  if (file === "unreadable") {
    return yield* new NotKnown({ why: "the declarations do not read" });
  }
  const [first] = meant;
  if (first === undefined) {
    return yield* new NotKnown({
      why: entries.some(({ reason }) => reason === "entry_unreadable")
        ? "a declaration does not read"
        : "no declaration signs in to GitHub with gh",
    });
  }
  const outcome = outcomes.get(first.index);
  const reason = first.reason ?? outcome?.reason;
  if (reason !== undefined) {
    return yield* new NotKnown({
      why: `its declaration is refused: ${reason}`,
    });
  }
  return yield* new NotKnown({
    why:
      outcome === undefined
        ? "its declaration is not taken yet"
        : "its declaration keeps no copy",
  });
});

/** The login of the account the declared copy is for, while that copy may be written. */
const login = Effect.fnUntraced(function* login() {
  const { handover, service } = yield* declaredCopy();
  const suite = suiteOf(service);
  if ((yield* accountsOf(suite)).length === 0) {
    return Option.none<Redacted.Redacted>();
  }
  const whose =
    handover.account ?? Option.getOrUndefined(yield* defaultOf(suite));
  if (whose === undefined) {
    return yield* new NotKnown({ why: "none of its accounts is the default" });
  }
  const record = (yield* accountsFor(service, handover)).find(
    ({ account }) => account === whose
  );
  if (
    record === undefined ||
    (yield* permissionFor(service, handover, record)) === undefined
  ) {
    return Option.none<Redacted.Redacted>();
  }
  return Option.some(yield* freshToken(service, record));
});

/** One question and its answer. The wide event says the right that was named, never the login. */
export const answerSocket = Effect.fn("github.socket")(function* answerSocket(
  method: string,
  url: string,
  body: string | undefined
) {
  const log = yield* EvlogLogger;
  const asked =
    method === "POST" && url === "/token" && body !== undefined
      ? readAsked(body)
      : Option.none();
  const answered = Effect.gen(function* answered() {
    if (Option.isNone(asked)) {
      return refused("bad-request");
    }
    log.set({ connect: { github: { right: asked.value.right } } });
    const token = yield* login();
    yield* sayOnChange(HANDING_OUT, undefined);
    return Option.isNone(token)
      ? refused("not-connected")
      : ({
          body: { token: Redacted.value(token.value) },
          status: 200,
        } satisfies Answer);
  });
  const answer = yield* answered.pipe(
    // Swallowed on purpose: whoever asked is told, and the account's row says why.
    Effect.catchTag("SignInRequired", () =>
      Effect.succeed(refused("sign-in-again"))
    ),
    Effect.catchTag("NotKnown", ({ why }) =>
      sayOnChange(HANDING_OUT, why).pipe(Effect.as(refused("github")))
    ),
    // Whatever else goes wrong is connect's own: logged, and said as no more than that.
    Effect.catchCause((cause) =>
      Effect.logError("the GitHub login could not be read", cause).pipe(
        Effect.as(refused("github"))
      )
    )
  );
  log.set({ connect: { status: answer.status } });
  return answer;
});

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
const inTheWay = (socket: string): string | undefined => {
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
const opened = async (server: Server, socket: string) => {
  try {
    const why = inTheWay(socket);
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
    Effect.promise(async () => await opened(server, socket)),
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
  yield* Effect.logInfo("the GitHub login is handed out on the socket");
  yield* Effect.sleep(LOOK_EVERY).pipe(
    Effect.repeat({ while: () => server.listening && isThere(socket, inode) })
  );
  return server.listening ? GONE : ENDED;
});

/** Serves the socket at `given` for as long as connect runs. What stops it is said, never fatal. */
export const listenForLogin = (given: string | undefined) =>
  Effect.gen(function* listening() {
    const socket = (given ?? "").trim();
    if (socket === "") {
      return;
    }
    if (!path.isAbsolute(socket)) {
      yield* Effect.logWarning(
        "the GitHub login is not handed out: CONNECT_GITHUB_SOCKET is not an absolute path"
      );
      return;
    }
    const run = Effect.runPromiseWith(
      yield* Effect.context<
        Exclude<Effect.Services<ReturnType<typeof answerSocket>>, EvlogLogger>
      >()
    );
    const answering: Answering = async (method, url, body) =>
      await run(
        answerSocket(method, url, body).pipe(
          withLogger("connect.github-socket")
        )
      );
    let said: string | undefined;
    while (true) {
      const why = yield* Effect.scoped(served(socket, answering));
      // Once for each reason, not every minute.
      if (why !== said) {
        yield* Effect.logWarning(`the GitHub login is not handed out: ${why}`);
      }
      // One that was open is said each time it ends.
      said = why === GONE || why === ENDED ? undefined : why;
      if (why !== GONE && why !== ENDED) {
        yield* Effect.sleep(LOOK_EVERY);
      }
    }
  });
