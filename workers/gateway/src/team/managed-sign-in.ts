// Rows 9 and 10: an administrator connects a pool account in two steps
// through Proxy, which keeps PKCE, the state and the provider exchange. The
// session gate in managed-admin.ts has checked the administrator twice before
// either step reaches Proxy. Proxy never receives the session: it gets a
// binding derived from it under a key this process makes at start, so a
// restart between the steps leaves the old start unreachable (Proxy answers
// 409 until it expires) and the administrator starts again.
import { createHmac, generateKeySync } from "node:crypto";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  approvedUrl,
  canonical,
  knownProvider,
  Slot,
} from "../pool-sign-in.ts";
import type { AccountControl } from "../pool-sign-in.ts";
import { SignInBlockedError } from "../proxy/client.ts";
import type { AdminStep, StepResult } from "./managed-admin.ts";
import { unavailable, unknown } from "./managed-framing.ts";
import type { Answer } from "./managed-framing.ts";

const strict = { onExcessProperty: "error" } as const;
const StartInput = Schema.Struct({ account: Slot });
const CompleteInput = Schema.Struct({
  account: Slot,
  callback: Schema.NonEmptyString,
});

const journaled = (answer: Answer): StepResult => ({ answer, journal: true });
const invalid: Answer = { status: 400, code: "invalid_request" };
const blocked: Answer = { status: 409, code: "blocked" };

// Proxy refused and wrote nothing, or may have acted.
const proxyFailure = (blockedByProxy: boolean): Answer =>
  blockedByProxy ? blocked : unknown;

export const signInSteps = (proxy: AccountControl) => {
  const key = generateKeySync("hmac", { length: 256 });
  const bind = (session: string) =>
    createHmac("sha256", key).update(session).digest("hex");
  // The slot's provider from Proxy's own inventory, read before any step.
  const providerOf = async (account: string, signal: AbortSignal) => {
    try {
      return knownProvider(await proxy.inventory(signal), account) ?? invalid;
    } catch {
      return unavailable;
    }
  };
  const start: AdminStep<typeof StartInput.Type> = {
    action: "sign-in.start",
    account: (input) => input.account,
    decode: (value) =>
      Option.getOrUndefined(
        Schema.decodeUnknownOption(StartInput)(value, strict)
      ),
    run: async (_principal, session, { account }, signal) => {
      const provider = await providerOf(account, signal);
      if ("status" in provider) {
        return journaled(provider);
      }
      let url: string;
      try {
        ({ url } = await proxy.signIn(account, bind(session), signal));
      } catch (error) {
        return journaled(proxyFailure(error instanceof SignInBlockedError));
      }
      return approvedUrl(url, provider)
        ? { data: Buffer.from(JSON.stringify({ url })), journal: true }
        : journaled(unknown);
    },
  };
  const complete: AdminStep<typeof CompleteInput.Type> = {
    action: "sign-in.complete",
    account: (input) => input.account,
    decode: (value) =>
      Option.getOrUndefined(
        Schema.decodeUnknownOption(CompleteInput)(value, strict)
      ),
    run: async (_principal, session, { account, callback }, signal) => {
      const provider = await providerOf(account, signal);
      if ("status" in provider) {
        return journaled(provider);
      }
      // The provider's fixed loopback callback, checked as data and never
      // fetched; Proxy checks it again against its single-use state.
      if (!canonical(callback, provider.callback)) {
        return journaled(invalid);
      }
      try {
        await proxy.complete(account, bind(session), callback, signal);
      } catch (error) {
        return journaled(proxyFailure(error instanceof SignInBlockedError));
      }
      let connected = false;
      try {
        const rows = await proxy.inventory(signal);
        connected = rows.some(
          (row) =>
            row.account === account &&
            row.provider === provider.id &&
            row.connected
        );
      } catch {
        connected = false;
      }
      // Stored but not yet seen connected: the administrator reads row 15.
      return connected
        ? {
            data: Buffer.from(JSON.stringify({ connected: true })),
            journal: true,
          }
        : journaled(unknown);
    },
  };
  return { start, complete };
};
