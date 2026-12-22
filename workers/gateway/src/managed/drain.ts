import type { Server } from "node:http";
import type { Duplex } from "node:stream";

// Leave time for pending replies to flush before the supervisor kills the process at 5 s.
export const MANAGED_GRACE_MS = 3500;
const FLUSH_MS = 250;

// Dashboard reads can be interrupted immediately. HTTP has its own grace.
export const managedShutdown = { shutdownGrace: 0 } as const;

export const managedDrain = (server: Server) => {
  const cutoff = new AbortController();
  const closed = Promise.withResolvers<undefined>();
  let stopping = false;
  let deadline = Number.POSITIVE_INFINITY;
  let timer: NodeJS.Timeout | undefined;

  // A listener retired by a settings change may still have long-running streams.
  // A process stop can shorten that deadline, never extend it.
  const stop = async (sockets: ReadonlySet<Duplex>, graceMs: number) => {
    const end = performance.now() + graceMs;
    if (end < deadline && !cutoff.signal.aborted) {
      deadline = end;
      clearTimeout(timer);
      timer = setTimeout(() => {
        cutoff.abort();
        timer = setTimeout(() => {
          for (const socket of sockets) {
            socket.destroy();
          }
        }, FLUSH_MS);
      }, graceMs);
    }
    if (!stopping) {
      stopping = true;
      server.close(() => {
        clearTimeout(timer);
        closed.resolve(undefined);
      });
      server.closeIdleConnections();
    }
    await closed.promise;
  };
  return { cutoff: cutoff.signal, stopping: () => stopping, stop };
};
