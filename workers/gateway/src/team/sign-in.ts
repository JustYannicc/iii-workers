import { createHmac, generateKeySync } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";

import { failure } from "../pool-http.ts";
import { providerLogin } from "../pool-sign-in.ts";
import type { AccountControl } from "../pool-sign-in.ts";
import { SignInBlockedError } from "../proxy/client.ts";
import type { Principal } from "../routing/types.ts";
import { adminFailure, verifyAdmin } from "./admin.ts";
import type { AdminAccess } from "./admin.ts";
import type { AdminRequest, AdminReply } from "./managed-http.ts";
import { refused, unavailable } from "./managed-http.ts";

const connected = Schema.is(Schema.Struct({ connected: Schema.Literal(true) }));

export const signIn = (
  access: AdminAccess,
  proxy: AccountControl,
  available: (account: string, signal: AbortSignal) => Promise<boolean>
) => {
  // Created once when the managed runtime opens. A restart invalidates
  // outstanding bindings without rotating the proxy transport credential.
  const key = generateKeySync("hmac", { length: 256 });
  const bind = (session: string) =>
    createHmac("sha256", key).update(session).digest("hex");
  return async (request: AdminRequest) => {
    const start = request.path === "/pool/v1/sign-in/start";
    if (!start && request.path !== "/pool/v1/sign-in/complete") {
      return failure(404);
    }
    let binding: Principal | undefined;
    let refusal: AdminReply | undefined;
    const verify = async (session: string) => {
      const answer = await Effect.runPromise(
        Effect.result(verifyAdmin(access, session, request.signal))
      );
      if (answer._tag === "Failure") {
        refusal = adminFailure(answer.failure);
        throw new Error("verification failed");
      }
      if (
        (request.actor !== undefined &&
          request.actor !== answer.success.caller) ||
        (binding && !isDeepStrictEqual(binding, answer.success))
      ) {
        refusal = refused(403, "access_denied");
        throw new Error("binding changed");
      }
      binding = answer.success;
      return answer.success;
    };
    const before = async (
      account: string,
      session: string,
      signal: AbortSignal
    ) => {
      refusal = unavailable();
      if (!binding || !(await available(account, signal))) {
        refusal = refused(409, "blocked");
        throw new Error("blocked");
      }
      // The availability check can wait. Authorize the same admin again at dispatch.
      await verify(session);
      refusal = undefined;
      return bind(session);
    };
    const login = providerLogin(verify, {
      inventory: proxy.inventory,
      signIn: async (account, session, signal) =>
        await proxy.signIn(
          account,
          await before(account, session, signal),
          signal
        ),
      complete: async (account, session, callback, signal) => {
        await proxy.complete(
          account,
          await before(account, session, signal),
          callback,
          signal
        );
      },
    });
    try {
      const reply = await login(request);
      if (refusal) {
        return refusal;
      }
      if (
        reply.status === 503 ||
        (!start && reply.status === 200 && !connected(reply.body))
      ) {
        return refused(502, "outcome_unknown");
      }
      return reply;
    } catch (error) {
      if (error instanceof SignInBlockedError) {
        return refused(409, "blocked");
      }
      return refusal ?? refused(502, "outcome_unknown");
    }
  };
};
