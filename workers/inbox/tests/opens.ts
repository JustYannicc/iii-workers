import { statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { Effect } from "effect";

import { listen } from "../src/decide/socket.ts";

/** The mode of the folder the page listens in, or why it does not. */
export const opens = async (socket: string) =>
  await Effect.runPromise(
    Effect.scoped(
      listen(createServer(), socket).pipe(
        Effect.map(() => statSync(path.dirname(socket)).mode % 0o1000)
      )
    ).pipe(Effect.catch(({ reason }) => Effect.succeed(reason)))
  );
