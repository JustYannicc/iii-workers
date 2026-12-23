// One thing an account's service asks of the person beside their sign-in, such as a certificate or a
// password for one function: its name and its form.
import { inputSend } from "./actions.ts";
import type { Give } from "./actions.ts";
import { ConnectionLogo } from "./connection-logo.tsx";
import { InputForm } from "./give.tsx";
import type { AccountRow, InputRow, SuiteRow } from "./suites.ts";

/** What it is called; of a sign-in shared by several services, also which one asks. */
export const InputLabel = ({
  input,
  suite,
}: {
  input: InputRow;
  suite: SuiteRow;
}) => (
  <>
    {suite.services.length > 1 && (
      <ConnectionLogo decorative service={input.service} size={16} />
    )}
    <span className="min-w-0">
      {input.label}
      {suite.services.length > 1 ? ` · ${input.serviceName}` : ""}
    </span>
  </>
);

export const OneInput = ({
  row,
  suite,
  give,
  input,
}: {
  readonly give: Give;
  readonly input: InputRow;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}) => (
  <InputForm
    heading={<InputLabel input={input} suite={suite} />}
    input={input}
    onGive={async (value) => {
      await give.giveInput(suite, row, input, value);
    }}
    pending={give.pending(inputSend(row.account, input))}
  />
);
