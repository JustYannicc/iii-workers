// The accounts page's writes: an account on or off, removed, and a sign-in started, finished,
// followed or abandoned. Each names the account by its index; the proxy wants its file name,
// which holds the email, so that is read from the proxy's own list and only ever sent back there.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  AccountNotFound,
  removeAccount,
  setEnabled,
  SIGN_IN_PROVIDERS,
  SignInRefused,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
} from "./accounts-contract.ts";
import type { SignInProvider } from "./accounts-contract.ts";
import { labelOf, readAccounts } from "./accounts.ts";
import { nudgeBalance } from "./balance-triggers.ts";
import { UnexpectedAnswer } from "./failures.ts";
import { readError } from "./fields.ts";
import { open } from "./handlers.ts";
import type { Connection } from "./management.ts";
import { scrubReason } from "./scrub.ts";
import type { NamedAccount } from "./scrub.ts";

const Anything = Schema.Struct({});

/** A refused write, its reason scrubbed of the account's file name and the host's paths. */
const scrubbed = (account?: NamedAccount) => (failure: UnexpectedAnswer) =>
  Effect.fail(
    new UnexpectedAnswer({
      instance: failure.instance,
      path: failure.path,
      reason: scrubReason(failure.reason, account),
      status: failure.status,
    })
  );

/** The account by its index, with the file name the proxy wants for a write. */
const accountByIndex = (connection: Connection, index: string) =>
  Effect.gen(function* findAccount() {
    const { entries } = yield* readAccounts(connection);
    const entry = entries.find((candidate) => candidate.auth_index === index);
    if (entry === undefined || entry.name === undefined || entry.name === "") {
      return yield* new AccountNotFound({
        index,
        instance: connection.instance.name,
      });
    }
    return { entry, name: entry.name };
  });

export const setEnabledLive = implement(
  setEnabled,
  ({ enabled, index, instance: name }) =>
    Effect.gen(function* setEnabledHandler() {
      const { connection, log } = yield* open(name);
      const { entry, name: file } = yield* accountByIndex(connection, index);
      const label = labelOf(connection.instance, entry);
      log.set({ gateway: { account: label, enabled } });
      // The index too: the proxy matches the name against auth IDs as well, and one may equal it.
      yield* connection
        .write("PATCH", "auth-files/status", Anything, {
          body: { auth_index: index, disabled: !enabled, name: file },
        })
        .pipe(Effect.catchTag("UnexpectedAnswer", scrubbed({ file, label })));
      yield* nudgeBalance(connection.instance.name, "account-change");
      return { enabled, index };
    })
);

export const removeAccountLive = implement(
  removeAccount,
  ({ index, instance: name }) =>
    Effect.gen(function* removeHandler() {
      const { connection, log } = yield* open(name);
      const { entry, name: file } = yield* accountByIndex(connection, index);
      const label = labelOf(connection.instance, entry);
      log.set({ gateway: { account: label, removed: true } });
      // Never `all`: that removes every account on the proxy.
      yield* connection
        .write("DELETE", "auth-files", Anything, { query: { name: file } })
        .pipe(Effect.catchTag("UnexpectedAnswer", scrubbed({ file, label })));
      yield* nudgeBalance(connection.instance.name, "account-change");
      return { index, removed: true };
    })
);

/** The proxy's own name for each vendor in its sign-in sessions. */
const PROXY_PROVIDER: Record<SignInProvider, string> = {
  antigravity: "antigravity",
  claude: "anthropic",
  codex: "codex",
  devin: "devin",
  kimi: "kimi",
  meta: "meta",
  xai: "xai",
};

const Started = Schema.Struct({
  flow: Schema.optionalKey(Schema.String),
  state: Schema.String,
  url: Schema.String,
  user_code: Schema.optionalKey(Schema.String),
});
// get-auth-status: a completed sign-in is "ok", with what became of the account it saved.
const Progress = Schema.Struct({
  adopted: Schema.optionalKey(Schema.Boolean),
  adoption_error: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  saved: Schema.optionalKey(Schema.Boolean),
  status: Schema.String,
  verification_error: Schema.optionalKey(Schema.String),
});

type SignInProgress =
  | { readonly status: "ok" | "wait" }
  | { readonly error: string; readonly status: "error" };

const failed = (
  reason: string | undefined,
  fallback: string
): SignInProgress => ({
  error: scrubReason(readError(reason) ?? fallback),
  status: "error",
});

/**
 * The proxy's word, read strictly: "ok" only for an account it saved and took into use. An
 * account it did not save (`saved: false`: the token never reached its store), or saved but could
 * not verify or did not adopt, is an error with the proxy's reason.
 */
export const progressOf = (answer: typeof Progress.Type): SignInProgress => {
  if (answer.status === "wait") {
    return { status: "wait" };
  }
  if (answer.status !== "ok") {
    return failed(answer.error, answer.status);
  }
  if (answer.saved === false) {
    return failed(undefined, "the proxy could not save the account");
  }
  if (
    answer.verification_error !== undefined &&
    answer.verification_error !== ""
  ) {
    return failed(
      answer.verification_error,
      "the account could not be verified"
    );
  }
  if (answer.adoption_error !== undefined && answer.adoption_error !== "") {
    return failed(
      answer.adoption_error,
      "the proxy did not take the account into use"
    );
  }
  if (answer.adopted === false) {
    return failed(
      undefined,
      "the proxy saved the account but did not take it into use"
    );
  }
  return { status: "ok" };
};

const refused = (provider: SignInProvider) => (failure: UnexpectedAnswer) =>
  Effect.fail(
    new SignInRefused({
      instance: failure.instance,
      provider,
      reason: scrubReason(failure.reason),
    })
  );

export const signInStartLive = implement(
  signInStart,
  ({ instance: name, provider }) =>
    Effect.gen(function* startHandler() {
      const { connection, log } = yield* open(name);
      log.set({ gateway: { signIn: { provider, step: "start" } } });
      // is_webui: the proxy listens for the vendor's callback itself and takes it from the page too.
      const { body } = yield* connection
        .read(SIGN_IN_PROVIDERS[provider], Started, { is_webui: "true" })
        .pipe(Effect.catchTag("UnexpectedAnswer", refused(provider)));
      // xAI, Meta and Kimi sign in with a code the person enters at the url; nothing to finish.
      const flow = body.flow === "device" ? "device" : "redirect";
      log.set({ gateway: { signIn: { flow } } });
      return {
        flow,
        provider,
        state: body.state,
        url: body.url,
        ...(body.user_code === undefined || body.user_code === ""
          ? {}
          : { userCode: body.user_code }),
      };
    })
);

export const signInFinishLive = implement(
  signInFinish,
  ({ instance: name, provider, redirectUrl, state }) =>
    Effect.gen(function* finishHandler() {
      const { connection, log } = yield* open(name);
      log.set({ gateway: { signIn: { provider, step: "finish" } } });
      const readProgress = connection
        .read("get-auth-status", Progress, { state })
        .pipe(Effect.map(({ body }) => progressOf(body)));
      const handedOver = yield* connection
        .write("POST", "oauth-callback", Progress, {
          body: {
            provider: PROXY_PROVIDER[provider],
            redirect_url: redirectUrl,
            state,
          },
        })
        .pipe(
          Effect.as(true),
          // 409: the flow is no longer pending. The proxy's own callback listener may have taken
          // the browser's answer first (same machine): the sign-in then says how it went.
          Effect.catchTag("UnexpectedAnswer", (failure) =>
            failure.status === 409
              ? Effect.succeed(false)
              : refused(provider)(failure)
          )
        );
      // The callback only hands the code over; the proxy exchanges it and says how that went.
      const progress = yield* readProgress;
      if (!handedOver && progress.status === "error") {
        log.set({ gateway: { signIn: { status: "error" } } });
        return yield* new SignInRefused({
          instance: connection.instance.name,
          provider,
          reason: progress.error,
        });
      }
      log.set({ gateway: { signIn: { status: progress.status } } });
      if (progress.status === "ok") {
        yield* nudgeBalance(connection.instance.name, "account-change");
      }
      return progress;
    })
);

export const signInStatusLive = implement(
  signInStatus,
  ({ instance: name, state }) =>
    Effect.gen(function* statusHandler() {
      const { connection, log } = yield* open(name);
      const { body } = yield* connection.read("get-auth-status", Progress, {
        state,
      });
      const progress = progressOf(body);
      log.set({
        gateway: { signIn: { status: progress.status, step: "status" } },
      });
      if (progress.status === "ok") {
        yield* nudgeBalance(connection.instance.name, "account-change");
      }
      return progress;
    })
);

export const signInCancelLive = implement(
  signInCancel,
  ({ instance: name, state }) =>
    Effect.gen(function* cancelHandler() {
      const { connection, log } = yield* open(name);
      log.set({ gateway: { signIn: { step: "cancel" } } });
      yield* connection.write("DELETE", "oauth-session", Anything, {
        query: { state },
      });
      return { cancelled: true };
    })
);
