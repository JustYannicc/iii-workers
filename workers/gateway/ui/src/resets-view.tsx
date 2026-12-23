import { Button } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { ConsoleNotConnected, failureOf } from "iii-effect-ui";
import { useAtom, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { CallFailed } from "iii-effect/contract";
import { RefreshCw } from "lucide-react";

// An account's limit resets in its row: how many, what each refills and until when, and the button
// that uses one after a question. Only the latest reading is shown: while it is read again no
// button works, and after a failed read nothing older is passed off as current.
import { ResetRefused } from "../../src/resets-contract.ts";
import type { AccountResets, ResetResult } from "../../src/resets-contract.ts";
import { accountName } from "./account-name.ts";
import { InlineError } from "./bits.tsx";
import type { Announce } from "./focus.ts";
import { useQuestion } from "./resets-question.tsx";
import type { Confirm } from "./resets-question.tsx";
import {
  dayText,
  outcomeText,
  refusedText,
  resetText,
  unansweredText,
  unknownText,
} from "./resets.ts";
import type { ReadResets } from "./resets.ts";
import * as State from "./state.ts";
import type { Account } from "./types.ts";

const isRefused = Schema.is(ResetRefused);
const isCallFailed = Schema.is(CallFailed);
const REFILLABLE = new Set(["claude", "codex"]);

/** A failed use in words. Without the gateway's own answer nobody knows how it went. */
const failureText = (failure: { readonly _tag: string }) => {
  if (isRefused(failure)) {
    return refusedText(failure);
  }
  if (failure instanceof ConsoleNotConnected) {
    return "Nothing was sent: this page is not connected to iii right now.";
  }
  return isCallFailed(failure)
    ? "The gateway did not answer. The reset may have been used: read again before you use another."
    : "Nothing was sent: the proxy could not be read.";
};

const Lines = ({
  disabled,
  entry,
  onUse,
}: {
  disabled: boolean;
  entry: ReadResets;
  onUse: (offer: string) => void;
}) => (
  <>
    {entry.resets.length === 0 && <p>None</p>}
    {entry.resets.map((reset) => {
      const { offer } = reset;
      const text = resetText(reset, entry.provider);
      return (
        <div className="gateway-ui-reset" key={text}>
          <span>{text}</span>
          {offer !== undefined && (
            <Button
              aria-label={`Use one: ${text}`}
              disabled={disabled}
              onClick={() => {
                onUse(offer);
              }}
              size="sm"
              variant="secondary"
            >
              Use one
            </Button>
          )}
        </div>
      );
    })}
    {entry.unreadable !== undefined && (
      <p className="gateway-ui-quiet">
        {entry.unreadable} more could not be read.
      </p>
    )}
  </>
);

/** How the last use in this tab went. */
const Used = ({
  failure,
  result,
}: {
  failure: Parameters<typeof failureText>[0] | undefined;
  result: ResetResult | undefined;
}) => {
  if (failure !== undefined) {
    return <InlineError message={failureText(failure)} />;
  }
  if (result === undefined) {
    return null;
  }
  return result.outcome === "reset" ? (
    <p>{outcomeText(result)}</p>
  ) : (
    <InlineError message={outcomeText(result)} />
  );
};

/** The limits a use read back, while the proxy has nothing newer. */
const newerLimits = (account: Account, used: ResetResult | undefined) => {
  const at = used?.limits?.observedAt;
  const known = account.limits.observedAt;
  return at !== undefined &&
    (known === undefined || Date.parse(at) > Date.parse(known))
    ? used?.limits
    : undefined;
};

const entryOf = (
  list: ReturnType<typeof useResetList>,
  index: string
): AccountResets | undefined =>
  AsyncResult.isSuccess(list)
    ? list.value.accounts.find((entry) => entry.index === index)
    : undefined;

const useResetList = () => useAtomValue(State.resets);

const Status = ({
  entry,
  failed,
}: {
  entry: AccountResets | undefined;
  failed: boolean;
}) => {
  if (entry !== undefined) {
    return entry.state === "unknown" ? <p>{unknownText(entry)}</p> : null;
  }
  return failed ? (
    <p>Unknown: the gateway could not read them.</p>
  ) : (
    <p className="gateway-ui-quiet">Reading…</p>
  );
};

/** What is known of the last use: the vendor's list and the record first, then this tab's answer. */
const LastUse = ({
  entry,
  failure,
  used,
}: {
  entry: AccountResets | undefined;
  failure: Parameters<typeof failureText>[0] | undefined;
  used: ResetResult | undefined;
}) => {
  const open = entry?.state === "read" ? entry.unanswered : undefined;
  // The line about the unanswered use says it already, with its time.
  const told =
    failure === undefined &&
    open !== undefined &&
    used?.outcome === "no_answer";
  return (
    <>
      {!told && <Used failure={failure} result={used} />}
      {open !== undefined && <p>{unansweredText(open)}</p>}
    </>
  );
};

/** One account's resets: the row's line, and the limits a use just read back. */
export const useResets = ({
  account,
  announce,
  confirm,
}: {
  account: Account;
  announce: Announce;
  confirm: Confirm;
}) => {
  const list = useResetList();
  const [result, send] = useAtom(State.useReset(account.index), {
    mode: "promise",
  });
  const asking = useQuestion(account, confirm);
  const busy = result.waiting;
  const used = busy
    ? undefined
    : Option.getOrUndefined(AsyncResult.value(result));
  const entry = entryOf(list, account.index);
  const name = accountName(account);

  const askAndUse = async (offer: string) => {
    const from = await asking.ask(offer);
    if (from === undefined) {
      return;
    }
    try {
      const answer = await send({
        account: from.account,
        index: from.index,
        offer,
      });
      announce(`${name}: ${outcomeText(answer)}`);
    } catch {
      // The row words the failure itself.
      announce(
        `${name}: no reset is confirmed. The row says why.`,
        "assertive"
      );
    }
  };

  // An API key has no resets, and the gateway lists none for it.
  const listed =
    REFILLABLE.has(account.kind) &&
    (entry !== undefined || !AsyncResult.isSuccess(list));
  return {
    limits: newerLimits(account, used),
    line: listed && (
      <div className="gateway-ui-resets">
        <span className="gateway-ui-window-name">Limit resets</span>
        <div className="gateway-ui-resets-lines">
          <Status
            entry={entry}
            failed={AsyncResult.isFailure(list) && !list.waiting}
          />
          {entry?.state === "read" && (
            <Lines
              disabled={busy || asking.reading || list.waiting}
              entry={entry}
              onUse={(offer) => {
                void askAndUse(offer);
              }}
            />
          )}
          {asking.reading && (
            <p className="gateway-ui-quiet">Reading its limits…</p>
          )}
          {busy && <p>Using one…</p>}
          {asking.problem !== undefined && (
            <InlineError message={asking.problem} />
          )}
          <LastUse
            entry={entry}
            failure={busy ? undefined : failureOf(result)}
            used={used}
          />
        </div>
      </div>
    ),
  };
};

/** When the resets were read, and the one way besides opening the page to read them again. */
export const ResetsRead = () => {
  const list = useResetList();
  const readAgain = useAtomRefresh(State.resets);
  const [readings, setReadings] = useAtom(State.resetReadings);
  const at = AsyncResult.isSuccess(list) ? list.value.readAt : undefined;
  return (
    <span className="gateway-ui-resets-read gateway-ui-quiet">
      {at !== undefined && <span>Limit resets read {dayText(at)}</span>}
      <Button
        disabled={list.waiting}
        onClick={() => {
          setReadings(readings + 1);
          readAgain();
        }}
        size="sm"
        variant="secondary"
      >
        <RefreshCw aria-hidden="true" size={16} />
        {list.waiting ? "Reading resets…" : "Read resets again"}
      </Button>
    </span>
  );
};
