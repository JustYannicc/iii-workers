import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { failure, ok } from "./pool-http.ts";
import type { PrivateRequest } from "./pool-http.ts";
import { verified } from "./pool-session.ts";
import type { Operator, Verify } from "./pool-session.ts";

export const Slot = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/u)
);
const Begin = Schema.Struct({ account: Slot });
const Complete = Schema.Struct({
  ...Begin.fields,
  callback: Schema.NonEmptyString,
});
const statePattern = /^[a-f0-9]{64}$/u;

const providers = [
  {
    id: "codex",
    authorize: "https://auth.openai.com/oauth/authorize",
    callback: "http://localhost:1455/auth/callback",
  },
  {
    id: "claude",
    authorize: "https://claude.ai/oauth/authorize",
    callback: "http://localhost:54545/callback",
  },
];
export const signInProvider = (provider: string) =>
  providers.find((item) => item.id === provider);

interface Account {
  readonly provider: string;
  readonly account: string;
  readonly connected: boolean;
}
export interface AccountControl {
  inventory: (signal: AbortSignal) => Promise<readonly Account[]>;
  signIn: (
    account: string,
    session: string,
    signal: AbortSignal
  ) => Promise<{ url: string }>;
  complete: (
    account: string,
    session: string,
    callback: string,
    signal: AbortSignal
  ) => Promise<void>;
}

export const knownProvider = (rows: readonly Account[], account: string) => {
  const matches = rows.filter((row) => row.account === account);
  const [first] = matches;
  if (!first || matches.some((row) => row.provider !== first.provider)) {
    return;
  }
  return signInProvider(first.provider);
};

export const approvedUrl = (
  raw: string,
  provider: (typeof providers)[number]
) => {
  const url = URL.parse(raw);
  if (!url || !raw.startsWith(`${provider.authorize}?`) || raw.includes("#")) {
    return false;
  }
  const redirects = url.searchParams.getAll("redirect_uri");
  const states = url.searchParams.getAll("state");
  return (
    redirects.length === 1 &&
    redirects[0] === provider.callback &&
    states.length === 1 &&
    statePattern.test(states[0] ?? "")
  );
};

export const canonical = (raw: string, expected: string) => {
  const url = URL.parse(raw);
  if (!url) {
    return false;
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  return (
    code !== null &&
    code.length > 0 &&
    !/\p{Cc}/u.test(code) &&
    state !== null &&
    statePattern.test(state) &&
    raw === `${expected}?${new URLSearchParams({ code, state }).toString()}`
  );
};

// Only the CLI listens on the registered loopback port. Validate the fixed
// callback as data. The proxy owns PKCE and single-use state bound to the
// session, account and provider. Never navigate to the callback here.
export const providerLogin =
  (verifySession: Verify<Operator>, proxy: AccountControl) =>
  async ({ handle, body, path, signal }: PrivateRequest) => {
    const principal = await verified(verifySession, handle, signal);
    if (principal?.admin !== true) {
      return failure(403);
    }
    const schema = path === "/pool/v1/sign-in/start" ? Begin : Complete;
    const input = Schema.decodeUnknownOption(schema, {
      onExcessProperty: "error",
    })(body);
    if (Option.isNone(input)) {
      return failure(400);
    }
    const { account } = input.value;
    const provider = knownProvider(await proxy.inventory(signal), account);
    if (!provider) {
      return failure(400);
    }
    const current = await verified(verifySession, handle, signal);
    if (current?.admin !== true) {
      return failure(403);
    }
    if (Schema.is(Complete)(input.value)) {
      if (!canonical(input.value.callback, provider.callback)) {
        return failure(400);
      }
      await proxy.complete(account, handle, input.value.callback, signal);
      const rows = await proxy.inventory(signal);
      return ok({
        connected: rows.some(
          (row) =>
            row.account === account &&
            row.provider === provider.id &&
            row.connected
        ),
      });
    }
    const { url } = await proxy.signIn(account, handle, signal);
    return approvedUrl(url, provider) ? ok({ url }) : failure(503);
  };
