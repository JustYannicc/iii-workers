// The windows of a running Obsidian, over its remote debugging port. What runs in a window is an
// expression in Obsidian's own terms; what comes out is checked once, here, by the caller's schema.
import { setTimeout as sleep } from "node:timers/promises";

import { Schema } from "effect";

const Pages = Schema.Array(
  Schema.Struct({
    type: Schema.String,
    webSocketDebuggerUrl: Schema.optionalKey(Schema.String),
  })
);

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      exceptionDetails: Schema.optionalKey(Schema.Unknown),
      result: Schema.Struct({ value: Schema.optionalKey(Schema.Unknown) }),
    }),
  })
);

const decodePages = Schema.decodeUnknownSync(Pages);
const decodeAnswer = Schema.decodeUnknownSync(Answer);

/** Asks again every quarter second until `done`; fails naming `what` after `seconds`. */
export const until = async (
  what: string,
  done: () => Promise<boolean> | boolean,
  seconds = 30,
  waited = 0
): Promise<void> => {
  if (await done()) {
    return;
  }
  if (waited > seconds * 1000) {
    throw new Error(`waited ${seconds} s for ${what}`);
  }
  await sleep(250);
  await until(what, done, seconds, waited + 250);
};

const evaluate = async (socket: WebSocket, expression: string) => {
  const answer = Promise.withResolvers<string>();
  socket.addEventListener(
    "message",
    ({ data }) => {
      answer.resolve(String(data));
    },
    { once: true }
  );
  socket.send(
    JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: { awaitPromise: true, expression, returnByValue: true },
    })
  );
  const { result } = decodeAnswer(await answer.promise);
  if (result.exceptionDetails !== undefined) {
    throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 600));
  }
  return result.result.value;
};

const connected = async (url: string) => {
  const socket = new WebSocket(url);
  const open = Promise.withResolvers<undefined>();
  socket.addEventListener("open", () => {
    open.resolve(undefined);
  });
  socket.addEventListener("error", () => {
    open.reject(new Error("no connection to Obsidian's window"));
  });
  await open.promise;
  return socket;
};

export interface ObsidianWindow {
  /** The value of `expression` in this window, as `schema` has it. One at a time. */
  readonly ask: <A>(
    schema: Schema.Codec<A, unknown>,
    expression: string
  ) => Promise<A>;
  /** Runs `expression` in this window, whatever it gives. */
  readonly run: (expression: string) => Promise<void>;
}

const windowOver = (socket: WebSocket): ObsidianWindow => ({
  ask: async (schema, expression) =>
    Schema.decodeUnknownSync(schema)(await evaluate(socket, expression)),
  run: async (expression) => {
    await evaluate(socket, expression);
  },
});

/** The vault each open window shows, by its name. */
export const windowsOf = async (port: number) => {
  const answer = await fetch(`http://127.0.0.1:${port}/json`);
  const pages = decodePages(await answer.json());
  const found = await Promise.all(
    pages.flatMap(({ type, webSocketDebuggerUrl: url }) =>
      type === "page" && url !== undefined
        ? [
            connected(url).then(async (socket) => {
              const shown = windowOver(socket);
              const name = await shown.ask(
                Schema.NullOr(Schema.String),
                "globalThis.app?.vault?.getName?.() ?? null"
              );
              return [name ?? "", shown] as const;
            }),
          ]
        : []
    )
  );
  return new Map(found);
};
