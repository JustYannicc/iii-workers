import type { Socket } from "node:net";

import { Schema } from "effect";

// A thread may still be loading the bundle when the main process gets TERM.
export const StopFlag = Schema.declare(
  (value: unknown): value is Int32Array<SharedArrayBuffer> =>
    value instanceof Int32Array &&
    value.length === 1 &&
    value.buffer instanceof SharedArrayBuffer
);

export const requireServing = (flag: typeof StopFlag.Type) => {
  if (Atomics.load(flag, 0) !== 0) {
    throw new Error("Watch is stopping");
  }
};

export const watchShutdown = () => {
  const flag = new Int32Array(
    new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
  );
  const controller = new AbortController();
  const sockets = new Set<Socket>();
  const open = (connect: () => Socket) => {
    requireServing(flag);
    const socket = connect();
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
    });
    return socket;
  };
  const begin = () => {
    if (Atomics.exchange(flag, 0, 1) !== 0) {
      return;
    }
    // A masked BEGIN or COMMIT can keep the pool open after the
    // invocation is abandoned. Cut the transport on the original clock.
    setTimeout(() => {
      for (const socket of sockets) {
        socket.destroy();
      }
    }, 5000).unref();
    controller.abort();
  };
  return { begin, flag, open, signal: controller.signal };
};
export type WatchShutdown = ReturnType<typeof watchShutdown>;
