// Where the device listener listens and whom it lets in, from the environment: the machine's
// choice, never a setting. A wrong value stops the start with a typed failure naming the variable.
import path from "node:path";

import { Data, Effect } from "effect";

/** Why the listener did not start: the environment names it wrongly, or it could not bind. */
export class ListenerFailed extends Data.TaggedError("ListenerFailed")<{
  readonly reason: "misconfigured" | "bind";
  readonly detail: string;
}> {
  /** What a failed start prints: the reason and the path or variable it concerns. */
  override get message() {
    return `${this.reason}: ${this.detail}`;
  }
}

/** Where the listener listens and whom it lets in. */
export type Place =
  | {
      readonly kind: "socket";
      readonly login: string;
      readonly mode: number;
      readonly socket: string;
    }
  | { readonly kind: "tcp"; readonly login: string; readonly port: number };

const DEFAULT_SOCKET_MODE = "600";
const OCTAL_MODE = /^[0-7]{3,4}$/u;
const MAX_MODE = 0o777;

const misconfigured = (detail: string) =>
  Effect.fail(new ListenerFailed({ detail, reason: "misconfigured" }));

const socketPlace = (
  login: string,
  socket: string,
  configured: string | undefined
): Effect.Effect<Place, ListenerFailed> => {
  const given = configured?.trim() ?? "";
  const written = given === "" ? DEFAULT_SOCKET_MODE : given;
  const mode = Number.parseInt(written, 8);
  if (!OCTAL_MODE.test(written) || mode > MAX_MODE) {
    return misconfigured(
      "CAPTURE_SOCKET_MODE must be a file mode of three or four octal digits, such as 600"
    );
  }
  if (
    process.platform === "win32" ||
    !socket.startsWith("/") ||
    socket.includes("\0") ||
    socket.endsWith("/") ||
    path.resolve(socket) !== socket
  ) {
    return misconfigured(
      "CAPTURE_SOCKET must be an absolute Unix socket path without dot segments"
    );
  }
  // The local name and the temporary names must all fit in sockaddr_un.
  const maxBytes = process.platform === "linux" ? 107 : 103;
  if (
    Buffer.byteLength(socket) > maxBytes ||
    Buffer.byteLength(path.dirname(socket)) + 23 > maxBytes
  ) {
    return misconfigured("CAPTURE_SOCKET or its containing folder is too long");
  }
  return Effect.succeed({ kind: "socket", login, mode, socket });
};

/** Where the listener listens, from the environment; `undefined` when it is off. */
export const listenerPlace = (
  env: NodeJS.ProcessEnv
): Effect.Effect<Place | undefined, ListenerFailed> => {
  const login = env.CAPTURE_ALLOWED_LOGIN?.trim();
  if (login === undefined || login === "") {
    return Effect.succeed(undefined);
  }
  const socket = env.CAPTURE_SOCKET?.trim();
  if (socket !== undefined && socket !== "") {
    return socketPlace(login, socket, env.CAPTURE_SOCKET_MODE);
  }
  const port = Number(env.CAPTURE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return misconfigured("CAPTURE_PORT must be a TCP port");
  }
  return Effect.succeed({ kind: "tcp", login, port });
};
