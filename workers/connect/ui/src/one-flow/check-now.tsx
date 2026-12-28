// Check now on an account, the same for every service: one press asks once, and its own button says
// so until the answer is there. Two accounts checked at once each wait for their own answer.
import { Button } from "console-blocks/ui/button";
import { useAtomSet } from "iii-effect-ui/react";

import { whoAloud } from "../look.ts";
import { useOneSend } from "../one-send.ts";
import { checkMcpAccount, checkNow, checkWithout } from "../state.ts";
import { checkStepAccount } from "../steps-state.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { FIX_WORDS } from "./status.ts";

/** A button among a line's words. The console's accent is too dark to read as text on its dark theme. */
export const AS_LINK = "text-foreground h-auto p-0 underline";

/** How it is drawn: as the one button of an account that does not work, or beside its last check. */
type CheckLook = "button" | "link";

interface Drawn {
  /** What the account is called, for a reader who cannot see its row. */
  readonly called: string;
  readonly look: CheckLook;
  /** Whether it cannot be pressed yet. */
  readonly off?: boolean;
}

const CheckButton = ({
  called,
  look,
  off = false,
  onCheck,
}: Drawn & { readonly onCheck: () => Promise<void> }) => {
  const { busy, inFlight, send } = useOneSend();
  const asLink = look === "link";
  return (
    <Button
      aria-label={`${FIX_WORDS.check}: ${called}`}
      className={asLink ? AS_LINK : undefined}
      disabled={busy || off}
      onClick={() => {
        if (!inFlight()) {
          void send(onCheck);
        }
      }}
      size="sm"
      variant={asLink ? "link" : "outline"}
    >
      {busy ? "Checking…" : FIX_WORDS.check}
    </Button>
  );
};

interface SuiteCheck {
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}

/** Asks the account's service, by way of connect. */
const CheckAccount = ({
  check: { row, suite },
  ...drawn
}: Drawn & { readonly check: SuiteCheck }) => {
  const ask = useAtomSet(
    checkNow({ account: row.account, service: suite.id }),
    { mode: "promise" }
  );
  return (
    <CheckButton
      {...drawn}
      onCheck={async () => {
        await ask({ suite, who: whoAloud(suite, row) });
      }}
    />
  );
};

interface StepCheck {
  readonly account: string;
  /** Whether the worker answered: the list says what. */
  readonly onAnswered: (answered: boolean) => void;
  readonly service: string;
}

/** Asks the worker that signed the account in. */
const CheckStepAccount = ({
  check: { account, onAnswered, service },
  ...drawn
}: Drawn & { readonly check: StepCheck }) => {
  const ask = useAtomSet(checkStepAccount({ account, service }), {
    mode: "promise",
  });
  return (
    <CheckButton
      {...drawn}
      onCheck={async () => {
        onAnswered(await ask(null));
      }}
    />
  );
};

/** An MCP account, as connect takes it for a check. */
interface McpCheck {
  readonly mcp: Parameters<typeof checkMcpAccount>[0];
  /** Whether its server was asked: the list says what came of it. */
  readonly onAsked: (asked: boolean) => void;
}

/** Has connect ask the account's MCP server. */
const CheckMcp = ({
  check: { mcp, onAsked },
  ...drawn
}: Drawn & { readonly check: McpCheck }) => {
  const ask = useAtomSet(checkMcpAccount(mcp), { mode: "promise" });
  return (
    <CheckButton
      {...drawn}
      onCheck={async () => {
        onAsked(await ask(null));
      }}
    />
  );
};

/** What works without an account: connect asks its worker when it lists the services. */
interface WithoutCheck {
  readonly without: true;
}

const CheckWithout = (drawn: Drawn) => {
  const ask = useAtomSet(checkWithout, { mode: "promise" });
  return (
    <CheckButton
      {...drawn}
      onCheck={async () => {
        await ask(undefined);
      }}
    />
  );
};

/** Who is asked whether an account works. */
export type Check = McpCheck | StepCheck | SuiteCheck | WithoutCheck;

export const CheckNow = ({
  check,
  ...drawn
}: Drawn & { readonly check: Check }) => {
  if ("without" in check) {
    return <CheckWithout {...drawn} />;
  }
  if ("suite" in check) {
    return <CheckAccount {...drawn} check={check} />;
  }
  return "mcp" in check ? (
    <CheckMcp {...drawn} check={check} />
  ) : (
    <CheckStepAccount {...drawn} check={check} />
  );
};
