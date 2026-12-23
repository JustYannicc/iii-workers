// The way from T3 Code to iii: HTTP on a Unix socket, one POST per call of the list in `calls.ts`.
// A small relay without network brings T3 Code's connections to the socket.
import { once } from "node:events";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Predicate, Schedule, Schema } from "effect";
import type { Duration } from "effect";
import { withLogger } from "evlog/effect";
import { sayingChanges } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { DOOR_CALLS, DoorRefused } from "./calls.ts";
import type { DoorCall } from "./calls.ts";

const PREFIX = "/v1/";
/** How much too long an input may be before its connection is cut off. None of it is kept. */
const CUT_OFF = 16_777_216;
/** This worker's user and the relay's group, nobody else. */
const SOCKET_MODE = 0o660;

const HOSTS = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/u;

const STATUS = {
  bad_input: 400,
  not_from_here: 403,
  not_on_the_list: 404,
  not_yours: 403,
  too_large: 413,
  unavailable: 503,
} as const;

const refuse = (why: DoorRefused["why"]) =>
  Effect.fail(new DoorRefused({ why }));

const readChunk = Schema.decodeUnknownSync(Schema.instanceOf(Uint8Array));

/**
 * The body; undefined when it is over the limit. The rest is read and dropped, so the sender gets
 * its answer; one that goes on far beyond is cut off.
 */
const bodyOf = async (request: IncomingMessage, longest: number) => {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request) {
    const chunk = readChunk(part);
    size += chunk.length;
    if (size > longest + CUT_OFF) {
      break;
    }
    if (size <= longest) {
      parts.push(chunk);
    }
  }
  return size > longest ? undefined : Buffer.concat(parts).toString("utf-8");
};

/** Answers one request, by the list and nothing else. */
const answer = (request: IncomingMessage, calls: readonly DoorCall[]) =>
  Effect.gen(function* answering() {
    const { headers, method, url } = request;
    // A page in T3 Code's browser names itself in `Origin`, and one that has pointed its own host
    // name here in `Host`: neither may write to iii.
    if (headers.origin !== undefined || !HOSTS.test(headers.host ?? "")) {
      return yield* refuse("not_from_here");
    }
    const call = calls.find(({ name }) => url === `${PREFIX}${name}`);
    if (method !== "POST" || call === undefined) {
      return yield* refuse("not_on_the_list");
    }
    if (headers["content-type"] !== "application/json") {
      return yield* refuse("bad_input");
    }
    const body = yield* Effect.tryPromise({
      catch: () => new DoorRefused({ why: "bad_input" }),
      try: async () => await bodyOf(request, call.longest),
    });
    const said = yield* body === undefined
      ? refuse("too_large")
      : call.run(body);
    return { call: call.name, said };
  });

const send = (response: ServerResponse, status: number, body: string) => {
  if (!response.headersSent && !response.destroyed) {
    response
      .writeHead(status, {
        "cache-control": "no-store",
        // What was not read of a refused request ends with its connection.
        connection: "close",
        "content-length": Buffer.byteLength(body),
        "content-type": "application/json",
      })
      .end(body);
  }
};

class DoorShut extends Schema.TaggedError<DoorShut>()("DoorShut", {
  /** The system's own word, such as `ENOENT`. */
  code: Schema.String,
}) {
  override get message() {
    return `its socket cannot be made (${this.code}); is its folder there, and this worker's?`;
  }
}

/**
 * What came in since the last line in the log, by call or refusal. One line a minute at most says
 * it: whoever can call here could otherwise fill the log as fast as it sends.
 */
const keepCount = (every: Duration.Input) =>
  Effect.gen(function* counting() {
    const counts = new Map<string, number>();
    yield* Effect.gen(function* sayCounts() {
      if (counts.size > 0) {
        const door = Object.fromEntries(counts);
        counts.clear();
        yield* Effect.void.pipe(
          withLogger("t3-code.door", { fields: { door } })
        );
      }
    }).pipe(Effect.delay(every), Effect.forever, Effect.forkScoped);
    return (what: string) => {
      counts.set(what, (counts.get(what) ?? 0) + 1);
    };
  });

const listen = (
  socket: string,
  calls: readonly DoorCall[],
  count: (what: string) => void
) =>
  Effect.gen(function* opening() {
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    const server = createServer(
      { maxHeaderSize: 16_384, requestTimeout: 30_000 },
      (request, response) => {
        run(
          answer(request, calls).pipe(
            Effect.map(({ call, said }) => ({
              body: said,
              status: 200,
              what: call,
            })),
            Effect.catchTag("DoorRefused", ({ why }) =>
              Effect.succeed({
                body: JSON.stringify({ refused: why }),
                status: STATUS[why],
                what: why,
              })
            ),
            Effect.catchCause(() =>
              Effect.succeed({
                body: JSON.stringify({ refused: "unavailable" }),
                status: STATUS.unavailable,
                what: "broken",
              })
            ),
            Effect.flatMap(({ body, status, what }) =>
              Effect.sync(() => {
                count(what);
                send(response, status, body);
              })
            )
          )
        );
      }
    );
    yield* Effect.acquireRelease(
      Effect.tryPromise({
        catch: (failure) =>
          new DoorShut({
            code:
              Predicate.hasProperty(failure, "code") &&
              Predicate.isString(failure.code)
                ? failure.code
                : "unknown",
          }),
        try: async () => {
          // Left by a run that was killed. Anything else at this path keeps the door shut.
          if (
            lstatSync(socket, { throwIfNoEntry: false })?.isSocket() === true
          ) {
            unlinkSync(socket);
          }
          server.listen(socket);
          await once(server, "listening");
          chmodSync(socket, SOCKET_MODE);
        },
      }),
      () =>
        Effect.promise(async () => {
          server.close();
          server.closeAllConnections();
          await once(server, "close");
        })
    );
  });

/** How soon the door is tried again while its folder is not there. */
const AGAIN = "15 seconds";
/** How often the log says what came in, when anything did. */
const EVERY = "1 minute";

interface Pace {
  readonly again?: Duration.Input;
  readonly every?: Duration.Input;
}

/**
 * Serves the list on `socket` until the scope closes. While the socket cannot be made, as when
 * T3 Code's machine is not set up yet, the rest of the worker goes on and this is tried again.
 */
export const openDoor = (
  socket: string,
  calls: readonly DoorCall[] = DOOR_CALLS,
  { again = AGAIN, every = EVERY }: Pace = {}
) =>
  // The count is made once, outside of what is tried again: its timer lives as long as the scope.
  keepCount(every).pipe(
    Effect.flatMap((count) =>
      listen(socket, calls, count).pipe(
        sayingChanges("the way in from T3 Code"),
        Effect.retry(Schedule.spaced(again))
      )
    )
  );
