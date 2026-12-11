// Connect's functions as the page calls them, over the console tab's engine client: the one place
// the page reaches the engine. Each call sends its contract's input type; a typed failure arrives
// as a rejected promise, which `errorMessage` from the console's format helpers turns into words.
import type { ExtensionIii } from "@iii-dev/console-ui";

import type {
  AccountEvent,
  AccountList,
  AccountsInput,
  ServiceList,
  ServicesInput,
  SignInInput,
  SignInLink,
  Snapshot,
} from "./types.ts";

// The list reads ask the engine which workers run and read state; a sign-in link is built
// without calling a service. None of them waits on anything outside the engine.
const TIMEOUT_MS = 20_000;

export interface ConnectApi {
  readonly read: () => Promise<Snapshot>;
  readonly signIn: (input: SignInInput) => Promise<SignInLink>;
  /** Calls `handler` with every connect::accounts::on-changed until the returned stop. */
  readonly watch: (handler: (event: AccountEvent) => void) => () => void;
}

// This tab's handler for the account events, observed as `<id>::<browserId>`.
const ACCOUNT_EVENTS = "iii::connect-ui::account-changed";

/**
 * The functions whose calls change what the page shows; it reads again when any of them runs,
 * in this tab, another tab or a sign-in finishing in the browser. on-changed is the one that
 * matters most: connect raises it when a sign-in finishes, an account needs a person, or one is
 * removed.
 */
export const CHANGES = [
  "connect::accounts::on-changed",
  "connect::accounts::set-default",
  "connect::accounts::rename",
  "connect::services::register",
  "connect::services::remove",
] as const;

export const connectApi = (iii: ExtensionIii): ConnectApi => {
  const call = async <T>(id: string, payload: Record<string, unknown>) =>
    await iii.call<T>(id, payload, { timeoutMs: TIMEOUT_MS });
  return {
    read: async () => {
      const services: ServicesInput = {};
      const accounts: AccountsInput = {};
      const [listed, connected] = await Promise.all([
        call<ServiceList>("connect::services::list", { ...services }),
        call<AccountList>("connect::accounts::list", { ...accounts }),
      ]);
      return { accounts: connected.accounts, services: listed.services };
    },
    signIn: async (input) =>
      await call<SignInLink>("connect::accounts::sign-in", { ...input }),
    watch: (handler) => {
      const off = iii.on<AccountEvent>(ACCOUNT_EVENTS, handler);
      // A console that cannot observe still shows the page: the list reads again on tab focus,
      // and a wait ends with Stop waiting.
      try {
        const stop = iii.observe(
          "connect::accounts::on-changed",
          `${ACCOUNT_EVENTS}::${iii.browserId}`
        );
        return () => {
          stop();
          off();
        };
      } catch {
        return off;
      }
    },
  };
};
