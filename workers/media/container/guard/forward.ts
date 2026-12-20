// The tools' only way out. Their container has no network: this listens where every program in it
// is told the proxy is (127.0.0.1:3128) and hands each connection, unread, to the guard's socket,
// which the guard serves from a container of its own. A program that does not use the proxy
// reaches nothing at all.
import { connect, createServer } from "node:net";
import type { Server } from "node:net";

/**
 * A listener, not yet listening, whose every connection goes on to the Unix socket at `to`. It caps
 * nothing itself: the guard behind it serves at most its own number at once.
 */
export const forwarder = (to: string): Server => {
  const server = createServer((client) => {
    const onward = connect({ path: to });
    // One side's failure ends both, and nothing else.
    client.on("error", () => {
      onward.destroy();
    });
    onward.on("error", () => {
      client.destroy();
    });
    client.pipe(onward).pipe(client);
  });
  return server;
};
