// A port for Anki's sync server in a test. The server is given its port as a number, some time
// after the test chose it, and nothing holds it until then. So it is none the system gives to
// whoever listens on port 0 or connects somewhere meanwhile: those start at 32768 on Linux and at
// 49152 on macOS, and this one is below both.
import { randomInt } from "node:crypto";

import { Effect } from "effect";

import { holderOf } from "../src/held.ts";

/** A free port on loopback, by the check the worker makes before it starts its server. */
export const serverPort = async () =>
  await Effect.runPromise(
    Effect.suspend(() => {
      const port = randomInt(20_000, 30_000);
      return Effect.flatMap(holderOf("127.0.0.1", port), ({ held }) =>
        held ? Effect.fail(`port ${port} is held`) : Effect.succeed(port)
      );
    }).pipe(Effect.retry({ times: 20 }))
  );
