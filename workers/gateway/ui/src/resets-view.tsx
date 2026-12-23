import { Button } from "@iii-dev/console-ui";
import type { useConfirm } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { CallFailed } from "iii-effect/contract";
import { RefreshCw } from "lucide-react";

// An account's limit resets in its row: how many, what each refills and until when, and the button
// that uses one after a question. Only the latest reading is shown: while it is read again no
// button works, and after a failed read nothing older is passed off as current.
import { ResetRefused } from "../../src/resets-contract.ts";
import type {
  AccountResets,
  Reset,
  ResetResult,
} from "../../src/resets-contract.ts";
import { accountName } from "./account-name.ts";
import { InlineError } from "./bits.tsx";
import type { Announce } from "./focus.ts";
import {
  dayText,
  outcomeText,
  question,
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
  return isCallFailed(failure)
    ? "The gateway did not answer. The reset may have been used: read again before you use another."
    : "Nothing was used: the proxy could not be read.";
};

const Lines = ({
  disabled,
  entry,
  onUse,
}: {
  disabled: boolean;
  entry: ReadResets;
  onUse: (reset: Reset, offer: string) => void;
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
                onUse(reset, offer);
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

const Outcome = ({ result }: { result: ResetResult }) =>
  result.outcome === "reset" ? (
    <p>{outcomeText(result)}</p>
  ) : (
    <InlineError message={outcomeText(result)} />
  );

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

/** One account's resets: the row's line, and the limits a use just read back. */
export const useResets = ({
  account,
  announce,
  confirm,
}: {
  account: Account;
  announce: Announce;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) => {
  const list = useResetList();
  const [result, send] = useAtom(State.useReset(account.index), {
    mode: "promise",
  });
  const busy = result.waiting;
  const used = busy
    ? undefined
    : Option.getOrUndefined(AsyncResult.value(result));
  const failure = busy ? undefined : failureOf(result);
  const entry = entryOf(list, account.index);
  const name = accountName(account);

  const askAndUse = async (from: ReadResets, reset: Reset, offer: string) => {
    const sure = await confirm({
      ...question(name, reset, from.provider),
      confirmLabel: "Use the reset",
      tone: "danger",
    });
    if (!sure) {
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

  const status = () => {
    if (entry !== undefined) {
      return entry.state === "unknown" ? <p>{unknownText(entry)}</p> : null;
    }
    return AsyncResult.isFailure(list) && !list.waiting ? (
      <p>Unknown: the gateway could not read them.</p>
    ) : (
      <p className="gateway-ui-quiet">Reading…</p>
    );
  };
  const missing = entry === undefined && AsyncResult.isSuccess(list);
  const nothing = used === undefined && failure === undefined;
  const hidden =
    !REFILLABLE.has(account.kind) || (missing && !list.waiting && nothing);

  return {
    limits: newerLimits(account, used),
    line: hidden ? null : (
      <div className="gateway-ui-resets">
        <span className="gateway-ui-window-name">Limit resets</span>
        <div className="gateway-ui-resets-lines">
          {status()}
          {entry?.state === "read" && (
            <Lines
              disabled={busy || list.waiting}
              entry={entry}
              onUse={(reset, offer) => {
                void askAndUse(entry, reset, offer);
              }}
            />
          )}
          {busy && <p>Using one…</p>}
          {used !== undefined && <Outcome result={used} />}
          {failure !== undefined && (
            <InlineError message={failureText(failure)} />
          )}
          {entry?.state === "read" && entry.unanswered !== undefined && (
            <p>{unansweredText(entry.unanswered)}</p>
          )}
        </div>
      </div>
    ),
  };
};

/** When the resets were read, and the one way besides opening the page to read them again. */
export const ResetsRead = () => {
  const list = useResetList();
  const readAgain = useAtomRefresh(State.resets);
  const at = AsyncResult.isSuccess(list) ? list.value.readAt : undefined;
  return (
    <span className="gateway-ui-resets-read gateway-ui-quiet">
      {at !== undefined && <span>Limit resets read {dayText(at)}</span>}
      <Button
        disabled={list.waiting}
        onClick={readAgain}
        size="sm"
        variant="secondary"
      >
        <RefreshCw aria-hidden="true" size={16} />
        {list.waiting ? "Reading resets…" : "Read resets again"}
      </Button>
    </span>
  );
};
