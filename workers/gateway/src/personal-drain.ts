import type { Server } from "node:http";
import type { Duplex } from "node:stream";

const interrupted = new WeakSet<Duplex>();
export const wasInterrupted = (socket: Duplex) => interrupted.has(socket);

export const personalDrain = (server: Server) => {
  let deadline = Infinity;
  let timer: NodeJS.Timeout | undefined;
  const closed = Promise.withResolvers<undefined>();
  let closing = false;
  return async (sockets: ReadonlySet<Duplex>, graceMs: number) => {
    // A process stop can shorten the grace of a listener retired by a move.
    const end = performance.now() + graceMs;
    if (end < deadline) {
      deadline = end;
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const socket of sockets) {
          if (!socket.destroyed) {
            interrupted.add(socket);
            socket.destroy();
          }
        }
      }, graceMs);
    }
    if (!closing) {
      closing = true;
      server.close(() => {
        // Node can close the server before the last sockets emit close. Their
        // handlers finish WebSocket records and start draining HTTP copies.
        let pending = sockets.size;
        const finished = () => {
          pending -= 1;
          if (pending === 0) {
            closed.resolve(undefined);
          }
        };
        if (pending === 0) {
          closed.resolve(undefined);
        }
        for (const socket of sockets) {
          socket.once("close", finished);
        }
      });
      server.closeIdleConnections();
    }
    await closed.promise;
    clearTimeout(timer);
  };
};
