import { get } from "node:http";
import path from "node:path";

import { Effect } from "effect";

import { BLOCKED } from "../container/guard/proxy.ts";

const AWAY =
  "The host's media guard is not answering on MEDIA_GUARD_SOCKET_DIR/proxy.sock.";
const UNSAFE = "The host's media guard does not refuse private addresses.";

// The worker cannot see the host guard's network. Ask for its own refusal before every
// link job, on a new connection in case the guard has been replaced since the last check.
export const checkHostGuard = (directory: string) =>
  Effect.callback<undefined, string>((resume, signal) => {
    const request = get(
      {
        agent: false,
        path: "http://127.0.0.1:9/",
        signal,
        socketPath: path.join(directory, "proxy.sock"),
      },
      (answer) => {
        answer.destroy();
        resume(
          answer.statusCode === 403 && answer.statusMessage === BLOCKED
            ? Effect.succeed(undefined)
            : Effect.fail(UNSAFE)
        );
      }
    );
    request.on("error", () => {
      resume(Effect.fail(AWAY));
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: "2 seconds",
      orElse: () => Effect.fail(AWAY),
    })
  );
