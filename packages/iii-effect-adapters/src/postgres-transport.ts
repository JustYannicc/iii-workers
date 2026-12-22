import { connect } from "node:net";

import { Redacted } from "effect";

// A frozen server cannot run its own timers. A pooled session can be idle
// between jobs, so count silence from the last read or write, including a
// COMMIT sent just before a caller deadline. The driver negotiates TLS.
export class PostgresSilenceError extends Error {
  override readonly name = "PostgresSilenceError";
}

export const postgresTransport = (
  url: Redacted.Redacted,
  silenceMs: number
) => {
  const { hostname, port, searchParams } = new URL(Redacted.value(url));
  // Match the pinned driver's last host and port overrides, including Unix sockets.
  const host =
    searchParams.getAll("host").at(-1) ??
    (hostname.startsWith("[")
      ? hostname.slice(1, -1)
      : decodeURIComponent(hostname));
  const number = Number(
    searchParams.getAll("port").at(-1) ?? (port === "" ? 5432 : port)
  );
  return {
    url,
    stream: () => {
      const socket = host.startsWith("/")
        ? connect({ path: `${host}/.s.PGSQL.${number}` })
        : connect({ host, port: number, noDelay: true });
      socket.setTimeout(silenceMs, () => {
        socket.destroy(new PostgresSilenceError());
      });
      return socket;
    },
  };
};
