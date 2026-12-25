import { Button } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import {
  clearings,
  ConsoleNotConnected,
  failureOf,
  visit,
} from "iii-effect-ui";
import { useAtom, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { CallFailed } from "iii-effect/contract";
import { RefreshCw } from "lucide-react";

// An account's limit resets in its row: how many, what each refills and until when, and the button
// that uses one after a question. The buttons work only on what this visit has just read. While that
// is read again, after a read that got no answer, and on what an earlier visit read, the last count
// is shown with its time and its buttons locked.
import { ResetRefused } from "../../src/resets-contract.ts";
import type { AccountResets, ResetResult } from "../../src/resets-contract.ts";
import { nameWithoutEmail } from "./account-name.ts";
import { InlineError } from "./bits.tsx";
import type { Announce } from "./focus.ts";
import { fromBefore } from "./old-figures.ts";
import { useQuestion } from "./resets-question.tsx";
import type { Confirm } from "./resets-question.tsx";
import {
  dayText,
  outcomeText,
  readText,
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

/** The resets as last read, and whether that is this visit's latest answer. */
const useResetList = () => {
  const list = useAtomValue(State.resets);
  const old = fromBefore(list, useAtomValue(visit));
  return {
    current: AsyncResult.isSuccess(list) && !list.waiting && !old,
    failed: AsyncResult.isFailure(list) && !list.waiting,
    /** The count is from an earlier visit, being read again, or could not be read again. */
    old: old || list.waiting || AsyncResult.isFailure(list),
    shown: Option.getOrUndefined(AsyncResult.value(list)),
    waiting: list.waiting,
  };
};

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
  current,
  entry,
  failure,
  index,
  used,
}: {
  /** The resets were read since the last use. */
  current: boolean;
  entry: AccountResets | undefined;
  failure: Parameters<typeof failureText>[0] | undefined;
  index: string;
  used: ResetResult | undefined;
}) => {
  const open = useAtomValue(State.unanswered).get(index);
  // The line about the unanswered use says it already, with its time.
  const told =
    current &&
    failure === undefined &&
    open !== undefined &&
    used?.outcome === "no_answer";
  return (
    <>
      {!told && <Used failure={failure} result={used} />}
      {open !== undefined && (
        <p>{unansweredText(open, entry?.state === "read")}</p>
      )}
    </>
  );
};

/**
 * An account's last use: sent, under way, and how it went. That is said only while the settings are
 * those it ended under, and where they changed meanwhile, only on the account it was sent for:
 * another place can have an account of its own under the same index.
 */
const useLastUse = (index: string, entry: AccountResets | undefined) => {
  const [result, send] = useAtom(State.useReset(index), { mode: "promise" });
  const ended = useAtomValue(State.resetEnded(index));
  const cleared = useAtomValue(clearings);
  const busy = result.waiting;
  const isSamePlace =
    ended?.cleared === cleared &&
    (ended.sent === cleared ||
      (entry?.state === "read" && entry.account === ended.account));
  if (busy || !isSamePlace) {
    return { busy, failure: undefined, send, used: undefined };
  }
  return {
    busy,
    failure: failureOf(result),
    send,
    used: Option.getOrUndefined(AsyncResult.value(result)),
  };
};

/** One account's resets: the row's line, and the limits a use just read back. */
export const useResets = ({
  account,
  announce,
  confirm,
  locked,
}: {
  account: Account;
  announce: Announce;
  confirm: Confirm;
  /** The account itself is from an earlier visit, so nothing may act on it yet. */
  locked: boolean;
}) => {
  const list = useResetList();
  const now = useAtomValue(State.now);
  const entry = list.shown?.accounts.find(
    ({ index }) => index === account.index
  );
  const { busy, failure, send, used } = useLastUse(account.index, entry);
  const asking = useQuestion(account, confirm);
  const name = nameWithoutEmail(account);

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
    (entry !== undefined || list.shown === undefined);
  return {
    limits: newerLimits(account, used),
    line: listed && (
      <div className="gateway-ui-resets">
        <span className="gateway-ui-window-name">Limit resets</span>
        <div className="gateway-ui-resets-lines">
          <Status entry={entry} failed={list.failed} />
          {entry?.state === "read" && (
            <Lines
              disabled={busy || locked || asking.reading || !list.current}
              entry={entry}
              onUse={(offer) => {
                void askAndUse(offer);
              }}
            />
          )}
          {entry?.state === "read" && list.old && list.shown !== undefined && (
            <p className="gateway-ui-quiet">
              As of {readText(list.shown.readAt, now)}
            </p>
          )}
          {asking.reading && (
            <p className="gateway-ui-quiet">Reading its limits…</p>
          )}
          {busy && <p>Using one…</p>}
          {asking.problem !== undefined && (
            <InlineError message={asking.problem} />
          )}
          <LastUse
            current={list.current}
            entry={entry}
            index={account.index}
            failure={failure}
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
  const at = list.shown?.readAt;
  return (
    <span className="gateway-ui-resets-read gateway-ui-quiet">
      {at !== undefined && (
        <span>
          Limit resets read {dayText(at)}
          {list.failed && " · Couldn’t read them again"}
        </span>
      )}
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
