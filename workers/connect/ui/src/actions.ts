// What a suite's rows hand the page: a sign-in to open, and what the person gives on the page.
// Nothing here calls the engine; page.tsx turns each into a call of state.ts.
import type { AppInput } from "./app-needed.tsx";
import type { InputValue, SecretField } from "./give.tsx";
import type { KeyInput } from "./key-form.tsx";
import type { Action, InputRow, SuiteRow } from "./suites.ts";

export type Start = (suite: SuiteRow, action: Action) => void;

/** What the page does with what a suite still needs, given on the page. */
export interface Give {
  readonly field: SecretField;
  /** Each send settles when connect has answered, so the form that sent it can wait for it. */
  readonly saveApp: (suite: SuiteRow, app: AppInput) => Promise<void>;
  readonly linkKey: (suite: SuiteRow, key: KeyInput) => Promise<void>;
  readonly giveInput: (
    suite: SuiteRow,
    account: string,
    input: InputRow,
    value: InputValue
  ) => Promise<void>;
  readonly forgetInput: (
    suite: SuiteRow,
    account: string,
    input: InputRow
  ) => void;
}
