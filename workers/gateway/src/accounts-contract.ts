/* oxlint-disable max-classes-per-file -- the two ways an account action fails, a few lines each. */
// What the accounts page changes on a proxy: an account enabled, disabled or removed, and a new
// sign-in. Each is a write on the proxy's management API.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { ReadFailure } from "./failures.ts";

export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()(
  "AccountNotFound",
  { index: Schema.String, instance: Schema.String }
) {
  override get message() {
    return `${this.instance} has no account with index ${this.index}`;
  }
}

export class SignInRefused extends Schema.TaggedError<SignInRefused>()(
  "SignInRefused",
  { instance: Schema.String, provider: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.instance} could not sign in to ${this.provider}: ${this.reason}`;
  }
}

/** The vendors whose sign-in the proxy runs itself, by the gateway's name for each. */
export const SIGN_IN_PROVIDERS = {
  antigravity: "antigravity-auth-url",
  claude: "anthropic-auth-url",
  codex: "codex-auth-url",
  devin: "devin-auth-url",
  kimi: "kimi-auth-url",
  meta: "meta-auth-url",
  xai: "xai-auth-url",
} as const;
export type SignInProvider = keyof typeof SIGN_IN_PROVIDERS;

const Provider = Schema.Literals([
  "antigravity",
  "claude",
  "codex",
  "devin",
  "kimi",
  "meta",
  "xai",
]).annotate({ description: "The vendor to sign in to" });

const Instance = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The instance's name from the settings. Omit it for the first instance.",
  })
);

const Index = Schema.String.annotate({
  description: "The account's index, as gateway::accounts::list reports it",
});

// Never empty or blank: the proxy answers "ok" to a status read without a state.
const State = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isTrimmed()
).annotate({
  description: "The sign-in's state, as gateway::sign-in::start returned it",
});

const Progress = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["wait", "ok", "error"]).annotate({
    description:
      "wait: not finished yet; ok: the account is in the proxy and in use; error: it failed, error says why",
  }),
});

const AccountFailure = Schema.Union([...ReadFailure.members, AccountNotFound]);
const SignInFailure = Schema.Union([...ReadFailure.members, SignInRefused]);

export const setEnabled = defineFunction({
  callers: "app",
  description:
    "Turns an account of a CLIProxyAPI instance on or off. A disabled account keeps its sign-in and serves no requests.",
  error: AccountFailure,
  id: "gateway::accounts::set-enabled",
  input: Schema.Struct({
    enabled: Schema.Boolean,
    index: Index,
    instance: Instance,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ enabled: Schema.Boolean, index: Schema.String }),
  visibility: ["app"],
});

export const removeAccount = defineFunction({
  callers: "app",
  description:
    "Removes an account from a CLIProxyAPI instance: its sign-in is deleted there. Signing in again adds it back.",
  error: AccountFailure,
  id: "gateway::accounts::remove",
  input: Schema.Struct({ index: Index, instance: Instance }),
  calledBy: "The person, by a button on the gateway's page, which no agent is",
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ index: Schema.String, removed: Schema.Boolean }),
  visibility: ["app"],
});

export const signInStart = defineFunction({
  callers: "app",
  description:
    "Starts a sign-in on a CLIProxyAPI instance for a vendor. In a redirect flow (Claude, Codex and others), open the returned url in a browser and sign in; the vendor then sends the browser to an address on localhost or 127.0.0.1 that may not load: pass that address to gateway::sign-in::finish. When the browser runs on the proxy's machine, the proxy takes that address itself, so follow gateway::sign-in::status meanwhile. In a device flow (xAI, Meta, Kimi), open the url and enter the returned userCode there; there is nothing to finish: follow gateway::sign-in::status until it says ok or error.",
  error: SignInFailure,
  id: "gateway::sign-in::start",
  input: Schema.Struct({ instance: Instance, provider: Provider }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    flow: Schema.optionalKey(
      Schema.Literals(["device", "redirect"]).annotate({
        description:
          "redirect (the default): sign in at url, then pass the address the browser lands on to gateway::sign-in::finish. device: enter userCode at url, then only follow gateway::sign-in::status.",
      })
    ),
    provider: Schema.String,
    state: Schema.String,
    url: Schema.String.annotate({ description: "Where the person signs in" }),
    userCode: Schema.optionalKey(
      Schema.String.annotate({
        description: "In a device flow, the code the person enters at url",
      })
    ),
  }),
  visibility: ["app"],
});

export const signInFinish = defineFunction({
  callers: "app",
  description:
    "Completes a redirect-flow sign-in with the address the vendor sent the browser to after signing in, and says how it went. When the proxy already took that address itself, this says how the sign-in went. A device-flow sign-in has nothing to finish: follow gateway::sign-in::status instead.",
  error: SignInFailure,
  id: "gateway::sign-in::finish",
  input: Schema.Struct({
    instance: Instance,
    provider: Provider,
    redirectUrl: Schema.String.annotate({
      description:
        "The full address the browser landed on after signing in (http://localhost:…/callback?code=… or http://127.0.0.1:…/callback?code=…)",
    }),
    state: State,
  }),
  onBehalf: "nobody_else",
  output: Progress,
  visibility: ["app"],
});

export const signInStatus = defineFunction({
  callers: "app",
  description:
    "Says whether a sign-in has finished: wait, ok or error. A device-flow sign-in is followed with this alone; ok means the proxy took the account into use, and a saved account it could not verify or use is an error with the reason.",
  error: ReadFailure,
  id: "gateway::sign-in::status",
  input: Schema.Struct({ instance: Instance, state: State }),
  output: Progress,
  readOnly: true,
  visibility: ["app"],
});

export const signInCancel = defineFunction({
  callers: "app",
  description: "Abandons a sign-in that has not finished.",
  error: ReadFailure,
  id: "gateway::sign-in::cancel",
  input: Schema.Struct({ instance: Instance, state: State }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ cancelled: Schema.Boolean }),
  visibility: ["app"],
});
