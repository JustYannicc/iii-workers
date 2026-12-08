// The rest of Zendesk's Support API v2, for what no typed function covers. Reading and writing are
// two functions so that rules can let an agent read freely and hold every write for approval.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { apiRead, apiWrite } from "./contracts.ts";
import { service } from "./service.ts";

export const apiReadLive = implement(apiRead, ({ account, path, query }) =>
  Effect.gen(function* apiReadHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: "GET", path } });
    const body = yield* service.send({ account, method: "GET", path, query });
    return { body: body ?? null };
  })
);

export const apiWriteLive = implement(apiWrite, (input) =>
  Effect.gen(function* apiWriteHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: input.method, path: input.path } });
    const body = yield* service.send({
      account: input.account,
      body: input.body,
      method: input.method,
      path: input.path,
      query: input.query,
    });
    return { body: body ?? null };
  })
);
