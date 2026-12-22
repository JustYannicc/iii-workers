// What an account's services may ask of the person beside their sign-in: a certificate, a password for
// one function. The row asks only for what is wanted now (a request was refused for want of it, or
// its service cannot work without it); the rest waits in a sheet the account's menu opens, for
// somebody who goes looking.
import { Tag } from "console-blocks/blocks/tag";
import { Button } from "console-blocks/ui/button";
import { FieldError } from "console-blocks/ui/field";

import { InputLabel } from "./account-services.tsx";
import { inputSend } from "./actions.ts";
import type { Give } from "./actions.ts";
import { InputForm } from "./give.tsx";
import { EXTRAS, QUIET, accountTitle } from "./look.ts";
import { useRowDialogs } from "./row-dialogs.ts";
import { FormFrame } from "./sheets.tsx";
import { wantedNow } from "./suites.ts";
import type { AccountRow, InputRow, SuiteRow } from "./suites.ts";

interface Props {
  readonly row: AccountRow;
  readonly suite: SuiteRow;
  readonly give: Give;
}

const OneInput = ({ row, suite, give, input }: Props & { input: InputRow }) => (
  <InputForm
    heading={<InputLabel input={input} suite={suite} />}
    input={input}
    onGive={async (value) => {
      await give.giveInput(suite, row, input, value);
    }}
    pending={give.pending(inputSend(row.account, input))}
  />
);

/** Why the row asks: what was tried, or that the service cannot do without. */
const whyAsked = (input: InputRow): string => {
  if (input.asked === undefined) {
    return `${input.serviceName} can't work without this.`;
  }
  return input.asked.doing === undefined
    ? `Something tried to use ${input.serviceName} and was stopped. It needs this from you.`
    : `Something tried to ${input.asked.doing} and was stopped. It needs this from you.`;
};

/**
 * What the row asks for now, each with why and its field; nothing on a finished account. A form is
 * keyed by its input alone, so what is typed stays when another refused request changes the why.
 */
export const AskedInputs = ({ row, suite, give }: Props) => {
  const { title } = accountTitle(row);
  const wanted = row.inputs.filter(wantedNow);
  if (wanted.length === 0) {
    return null;
  }
  const asked = wanted.filter((input) => input.asked !== undefined);
  return (
    <section
      aria-label={`Needed from you for ${title}`}
      className="flex flex-col gap-3 rounded-lg border p-3"
    >
      {wanted.map((input, index) => {
        const why = whyAsked(input);
        const before = wanted[index - 1];
        // Said once over the inputs of one refused request.
        const isSaid = before !== undefined && whyAsked(before) === why;
        return (
          <div
            className="flex flex-col gap-3"
            key={`${input.service}:${input.name}`}
          >
            {!isSaid && (
              <p className="text-sm font-medium text-pretty">{why}</p>
            )}
            <OneInput give={give} input={input} row={row} suite={suite} />
          </div>
        );
      })}
      {asked.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            aria-label={`Not now: stop asking ${title} for this`}
            onClick={() => {
              give.putAwayInputs(suite, row, asked);
            }}
            size="sm"
            variant="ghost"
          >
            Not now
          </Button>
          <p className={QUIET}>
            Once you&rsquo;ve given it, ask again for what was stopped.
          </p>
        </div>
      )}
    </section>
  );
};

/** Every input the account's services may ask for, given or not, in a sheet the menu opens. */
export const ExtraInputs = ({
  row,
  suite,
  give,
  open,
  onOpenChange,
  problem,
}: Props & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What connect said of the suite's last try. */
  problem: string | null;
}) => {
  const { confirm } = useRowDialogs();
  const { title } = accountTitle(row);
  const forget = async (input: InputRow) => {
    const sure = await confirm({
      confirmLabel: "Forget",
      description: `What you gave for ${title} is deleted. You can give it again here.`,
      title: `Forget ${input.label}?`,
      tone: "danger",
    });
    if (sure) {
      give.forgetInput(suite, row, input);
    }
  };
  return (
    <FormFrame
      description={
        row.inputs.some((input) => input.always === true)
          ? "Each is only for what it says."
          : "Each is only for what it says. Everything else works without it."
      }
      onOpenChange={onOpenChange}
      open={open}
      title={`${EXTRAS} for ${title}`}
    >
      <ul className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-4">
        {row.inputs.map((input) => (
          <li
            className="flex flex-col gap-2"
            key={`${input.service}:${input.name}`}
          >
            {input.given && (
              <div className="flex items-center gap-2">
                <Tag tone="good">Given</Tag>
                <Button
                  aria-label={`Forget ${input.label} for ${title}`}
                  onClick={() => {
                    void forget(input);
                  }}
                  size="sm"
                  variant="ghost"
                >
                  Forget
                </Button>
              </div>
            )}
            <OneInput give={give} input={input} row={row} suite={suite} />
          </li>
        ))}
        {problem !== null && (
          <li>
            <FieldError>{problem}</FieldError>
          </li>
        )}
      </ul>
    </FormFrame>
  );
};
