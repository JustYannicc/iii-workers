// Where connect's pages send a browser on another worker's word: a vault's pick page, an MCP
// server's sign-in. Whatever answers that function chooses the address, so the page goes there
// only when the function is served by the worker meant to serve it, and the address is https
// (or the engine's own address) at an origin the service or the engine declares.
import { Effect, Option } from "effect";
import { call } from "iii-effect";

import { functionsList, workersList } from "./callees.ts";

/**
 * The worker that serves a function now: listed once, by a worker connected under that name. None
 * when nobody does, when it is listed more than once (one per namespace), or when the engine cannot
 * say; a function the engine cannot tie to a worker it names after the id, so a name is believed
 * only when a worker by that name is connected.
 */
export const servedBy = Effect.fn("connect.servedBy")(function* servedBy(
  functionId: string
) {
  const [listed, running] = yield* Effect.all(
    [
      call(functionsList, {}).pipe(Effect.option),
      call(workersList, {}).pipe(Effect.option),
    ],
    { concurrency: "unbounded" }
  );
  const rows = Option.match(listed, {
    onNone: () => [],
    onSome: ({ functions }) =>
      functions.filter((each) => each.function_id === functionId),
  });
  const [row] = rows;
  if (rows.length !== 1 || row === undefined || row.worker_name === null) {
    return Option.none<string>();
  }
  const name = row.worker_name;
  const connected = Option.match(running, {
    onNone: () => false,
    onSome: ({ workers }) =>
      workers.some(
        (worker) => worker.name === name && worker.status === "connected"
      ),
  });
  return connected ? Option.some(name) : Option.none<string>();
});

/** The origin of an address, or none when it is not one. */
export const originOf = (address: string): string | undefined =>
  URL.canParse(address) ? new URL(address).origin : undefined;

/**
 * Whether a browser may be sent to `target`: https at one of `allowed` origins, or exactly the
 * engine's own address (`own`, which may be plain http on the engine's machine).
 */
export const mayRedirect = (
  target: string,
  allowed: readonly string[],
  own: string
): boolean => {
  if (!URL.canParse(target)) {
    return false;
  }
  const url = new URL(target);
  if (url.origin === originOf(own)) {
    return true;
  }
  return url.protocol === "https:" && allowed.includes(url.origin);
};
