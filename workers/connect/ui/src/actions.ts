// What a suite's rows hand the page: a sign-in to open, and what the person gives on the page.
// Nothing here calls the engine; page.tsx turns each into a call of state.ts.
import type { InputValue } from "./give.tsx";
import type { SignInWay } from "./here.ts";
import { sendKey } from "./one-send.ts";
import { pastedOnce } from "./state.ts";
import type { AppGiven, KeyGiven } from "./state.ts";
import type {
  AccountRow,
  Action,
  AppInput,
  InputRow,
  Mutable,
  SuiteRow,
  KeyInput,
} from "./suites.ts";

/** A sign-in click: in iii's browser where it can, unless the person asked otherwise (`way`). */
export type Start = (suite: SuiteRow, action: Action, way?: SignInWay) => void;

/** What a key's send is keyed by in the page's guard: the service a new account is linked at. */
export const keySend = (suite: SuiteRow): string =>
  sendKey("key", suite.keyHere?.service ?? suite.id);

/** Pass the form's plain fields through, but put the secret in a holder the atom empties. */
export const keyForPage = (
  suite: SuiteRow,
  { key, ...given }: KeyInput
): KeyGiven => {
  const service = suite.keyHere?.service ?? suite.id;
  return key === undefined
    ? { ...given, service, suite }
    : { ...given, key: pastedOnce(key), service, suite };
};

/** The same for an OAuth app: its secret, and the one of its client for agents. */
export const appForPage = (
  suite: SuiteRow,
  { agents, secret, ...given }: AppInput
): AppGiven => {
  const app: Mutable<AppGiven> = { ...given, suite };
  if (secret !== undefined) {
    app.secret = pastedOnce(secret);
  }
  if (agents === undefined) {
    return app;
  }
  if (agents === "remove") {
    return { ...app, agents };
  }
  const { clientId, secret: pasted } = agents;
  app.agents =
    pasted === undefined
      ? { clientId }
      : { clientId, secret: pastedOnce(pasted) };
  return app;
};

/** What an OAuth app's send is keyed by: the suite it is for. */
export const appSend = (suite: SuiteRow): string => sendKey("app", suite.id);

/** What an account's input's send is keyed by: the service, the account and the input. */
export const inputSend = (account: string, input: InputRow): string =>
  sendKey("input", input.service, account, input.name);

/** What the page does with what a suite still needs, given on the page. */
export interface Give {
  /** Whether a send keyed so (keySend, appSend, inputSend) is in flight on the page. */
  readonly pending: (key: string) => boolean;
  /** Each send settles when connect has answered, so the form that sent it can wait for it. */
  readonly removeApp: (suite: SuiteRow, ref: string) => Promise<void>;
  readonly saveApp: (suite: SuiteRow, app: AppInput) => Promise<void>;
  /** The same for a suite's first app, and its first sign-in at once, from the same click. */
  readonly saveAppAndSignIn: (suite: SuiteRow, app: AppInput) => Promise<void>;
  readonly linkKey: (suite: SuiteRow, key: KeyInput) => Promise<void>;
  /**
   * A consent to replace the key kept where one account's declared copy goes, asked of connect
   * after the person said replace: its id, or undefined when connect gave none.
   */
  readonly consent: (
    suite: SuiteRow,
    account: string | undefined,
    /** The service whose copy it is for: the one the paste or sign-in names. */
    service: string,
    /** Whether the person still waits for it: why connect gave none is said only then. */
    isWanted: () => boolean
  ) => Promise<string | undefined>;
  /** For an account's row: connect's name for it is sent, its identity named. */
  readonly giveInput: (
    suite: SuiteRow,
    row: AccountRow,
    input: InputRow,
    value: InputValue
  ) => Promise<void>;
  /** Stops asking for inputs a refused request wanted; what is given stays. */
  readonly putAwayInputs: (
    suite: SuiteRow,
    row: AccountRow,
    inputs: readonly InputRow[]
  ) => void;
}
