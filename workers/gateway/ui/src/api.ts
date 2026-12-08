// The gateway's functions as the page calls them, over the console tab's engine client. Every call
// goes to the first instance in the gateway's settings, with its contract's input type. A typed
// failure arrives as a rejected promise; `errorMessage` from the console's format helpers turns it
// into words.
import type { ExtensionIii } from "@iii-dev/console-ui";

import type {
  AccountList,
  ListInput,
  RemoveInput,
  SetEnabledInput,
  SignInFinishInput,
  SignInProgress,
  SignInProvider,
  SignInStarted,
  SignInStartInput,
  SignInStateInput,
} from "./types.ts";

// How long the page waits for an answer. One proxy call may take the gateway's requestSeconds,
// at most 120 s; a write or a finish is two of them. So: two calls at the most plus a margin for
// writes, one plus a margin for reads, and a call that runs out is never mistaken for a refusal of
// a write the proxy may still have made (the list is re-read after every action either way).
const READ_TIMEOUT_MS = 150_000;
const WRITE_TIMEOUT_MS = 2 * 120_000 + 30_000;

export interface GatewayApi {
  readonly list: () => Promise<AccountList>;
  readonly setEnabled: (index: string, enabled: boolean) => Promise<unknown>;
  readonly remove: (index: string) => Promise<unknown>;
  readonly signInStart: (provider: SignInProvider) => Promise<SignInStarted>;
  readonly signInFinish: (
    provider: SignInProvider,
    state: string,
    redirectUrl: string
  ) => Promise<SignInProgress>;
  readonly signInStatus: (state: string) => Promise<SignInProgress>;
  readonly signInCancel: (state: string) => Promise<unknown>;
}

/** The functions whose calls change the list: the page re-reads it when any of them runs. */
export const LIST_CHANGES = [
  "gateway::accounts::set-enabled",
  "gateway::accounts::remove",
  "gateway::sign-in::finish",
] as const;

export const gatewayApi = (iii: ExtensionIii): GatewayApi => {
  const read = async <T>(id: string, payload: Record<string, unknown>) =>
    await iii.call<T>(id, payload, { timeoutMs: READ_TIMEOUT_MS });
  const write = async <T>(id: string, payload: Record<string, unknown>) =>
    await iii.call<T>(id, payload, { timeoutMs: WRITE_TIMEOUT_MS });
  return {
    list: async () => {
      const input: ListInput = {};
      return await read<AccountList>("gateway::accounts::list", { ...input });
    },
    remove: async (index) => {
      const input: RemoveInput = { index };
      return await write("gateway::accounts::remove", { ...input });
    },
    setEnabled: async (index, enabled) => {
      const input: SetEnabledInput = { enabled, index };
      return await write("gateway::accounts::set-enabled", { ...input });
    },
    signInCancel: async (state) => {
      const input: SignInStateInput = { state };
      return await write("gateway::sign-in::cancel", { ...input });
    },
    signInFinish: async (provider, state, redirectUrl) => {
      const input: SignInFinishInput = { provider, redirectUrl, state };
      return await write<SignInProgress>("gateway::sign-in::finish", {
        ...input,
      });
    },
    signInStart: async (provider) => {
      const input: SignInStartInput = { provider };
      return await write<SignInStarted>("gateway::sign-in::start", {
        ...input,
      });
    },
    signInStatus: async (state) => {
      const input: SignInStateInput = { state };
      return await read<SignInProgress>("gateway::sign-in::status", {
        ...input,
      });
    },
  };
};
