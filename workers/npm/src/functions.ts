import { Effect, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountStatus } from "./contracts.ts";
import { service } from "./service.ts";

export const accountStatusLive = implement(accountStatus, ({ account }) =>
  Effect.gen(function* statusOfAccount() {
    const log = yield* EvlogLogger;
    const found = yield* service.find(account);
    const status = found.key_unchecked ? "unchecked" : found.status;
    const hasCheckError = found.last_error !== undefined;
    log.set({ npm: { hasCheckError, status } });
    return {
      ...Struct.pick(found, ["account", "checked_at"]),
      has_check_error: hasCheckError,
      status,
    };
  })
);
