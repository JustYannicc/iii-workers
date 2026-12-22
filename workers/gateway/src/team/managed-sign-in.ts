// Rows 9 and 10: an administrator connects a pool account in two steps
// through Proxy, which keeps PKCE, the state and the provider exchange. The
// session gate in managed-admin.ts has checked the administrator twice before
// either step reaches Proxy. Proxy never receives the session: it gets a
// binding derived from it under a key this process makes at start, so a
// restart between the steps leaves the old start unreachable (Proxy answers
// 409 until it expires) and the administrator starts again.
import { createHmac, generateKeySync } from "node:crypto";
import { once } from "node:events";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  approvedUrl,
  canonical,
  signInProvider,
  Slot,
} from "../pool-sign-in.ts";
import type { AccountControl } from "../pool-sign-in.ts";
import { SignInBlockedError } from "../proxy/client.ts";
import type { ExpectedSlot } from "../proxy/client.ts";
import { JOURNAL_MS } from "./managed-admin.ts";
import type { AdminStep, StepResult } from "./managed-admin.ts";
import { unknown } from "./managed-framing.ts";
import type { Answer } from "./managed-framing.ts";

const strict = { onExcessProperty: "error" } as const;
const StartInput = Schema.Struct({ account: Slot });
const CompleteInput = Schema.Struct({
  account: Slot,
  callback: Schema.NonEmptyString,
});

type Provider = NonNullable<ReturnType<typeof signInProvider>>;
interface Target {
  readonly account: string;
  readonly provider: Provider;
}

const journaled = (answer: Answer): StepResult => ({ answer, journal: true });
const invalid: Answer = { status: 400, code: "invalid_request" };
const blocked: Answer = { status: 409, code: "blocked" };

// Proxy refused and wrote nothing, or may have acted.
const proxyFailure = (blockedByProxy: boolean): Answer =>
  blockedByProxy ? blocked : unknown;

// A slot the deployment signs in (not a service or inactive one) and its
// provider, from the deployment's own configuration: nothing is read from
// Proxy between the session's second check and the step.
export const targetOf =
  (slots: readonly ExpectedSlot[]) =>
  (account: string): Target | undefined => {
    const slot = slots.find(
      (candidate) =>
        candidate.account === account &&
        candidate.service !== true &&
        candidate.inactive !== true
    );
    const provider = slot && signInProvider(slot.provider);
    return provider === undefined ? undefined : { account, provider };
  };

// Five fresh synthetic reads after a swap took 1–2 ms each. Allow for a
// network round trip, but leave the audit its full bound and 1 s to reply.
const CONNECTIVITY_MS = 1000;
const REPLY_MS = 1000;

const connectedNow = async (
  proxy: AccountControl,
  { account, provider }: Target,
  signal: AbortSignal,
  remainingMs: number
) => {
  const ms = Math.min(CONNECTIVITY_MS, remainingMs - JOURNAL_MS - REPLY_MS);
  if (ms <= 0 || signal.aborted) {
    return false;
  }
  // A shared read may have started before the credential changed.
  const check = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  try {
    const rows = await Promise.race([
      once(check, "abort").then(() => [] as const),
      proxy.inventory(check),
    ]);
    return (
      !check.aborted &&
      rows.some(
        (row) =>
          row.account === account &&
          row.provider === provider.id &&
          row.connected
      )
    );
  } catch {
    return false;
  }
};

export const signInSteps = (
  proxy: AccountControl,
  slots: readonly ExpectedSlot[]
) => {
  const key = generateKeySync("hmac", { length: 256 });
  const bind = (session: string) =>
    createHmac("sha256", key).update(session).digest("hex");
  const target = targetOf(slots);
  const start: AdminStep<Target> = {
    action: "sign-in.start",
    account: (input) => input.account,
    decode: (value) => {
      const input = Option.getOrUndefined(
        Schema.decodeUnknownOption(StartInput)(value, strict)
      );
      return input && target(input.account);
    },
    run: async (_principal, session, { account, provider }, signal) => {
      let url: string;
      try {
        ({ url } = await proxy.signIn(account, bind(session), signal));
      } catch (error) {
        return journaled(proxyFailure(error instanceof SignInBlockedError));
      }
      // Proxy already holds the slot even if the audit withholds the link.
      return approvedUrl(url, provider)
        ? {
            data: Buffer.from(JSON.stringify({ url })),
            journal: true,
            applied: true,
          }
        : journaled(unknown);
    },
  };
  const complete: AdminStep<Target & { readonly callback: string }> = {
    action: "sign-in.complete",
    account: (input) => input.account,
    decode: (value) => {
      const input = Option.getOrUndefined(
        Schema.decodeUnknownOption(CompleteInput)(value, strict)
      );
      if (input === undefined) {
        return;
      }
      const found = target(input.account);
      return found === undefined
        ? undefined
        : { ...found, callback: input.callback };
    },
    run: async (
      _principal,
      session,
      { account, provider, callback },
      signal,
      remainingMs
    ) => {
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
      const connected = await connectedNow(
        proxy,
        { account, provider },
        signal,
        remainingMs()
      );
      const reply = connected
        ? { connected }
        : {
            connected,
            confirmation: { written: true, check: "/pool/v1/sign-in/status" },
          };
      return {
        data: Buffer.from(JSON.stringify(reply)),
        journal: true,
        applied: true,
      };
    },
  };
  return { start, complete };
};
