import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { poolMode } from "./pool-contracts.ts";
import { privateHttp } from "./pool-http.ts";
import type { Reply } from "./pool-http.ts";
import { operatorSessions } from "./pool-session.ts";
import type { Authorized, Operator, Verify } from "./pool-session.ts";
import { providerLogin } from "./pool-sign-in.ts";
import type { AccountControl } from "./pool-sign-in.ts";

export const poolModeLive = (mode: typeof poolMode.output.Type.mode) =>
  implement(poolMode, () =>
    Effect.gen(function* readMode() {
      (yield* EvlogLogger).set({ mode });
      return { mode };
    })
  );

export const poolEndpoints = <P extends Operator>(
  deps: {
    origin: string;
    accessPort: number;
    verifySession: Verify<P>;
    proxy: AccountControl;
  },
  authorized: (request: Authorized<P>) => Promise<Reply>
) =>
  privateHttp(
    deps.origin,
    operatorSessions(deps.accessPort, deps.verifySession, authorized),
    providerLogin(deps.verifySession, deps.proxy)
  );
