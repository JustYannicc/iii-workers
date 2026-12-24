import { Button } from "@iii-dev/console-ui";
import { Power, PowerOff, RotateCw, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

// One account: its name, plan and state, each limit window as a thin meter, its pauses and the
// vendor's last refusal, and what can be done with it.
import { accountName, accountTag } from "./account-name.ts";
import { accountState, modelCooldowns } from "./account-state.ts";
import type { AccountState, Tone } from "./account-state.ts";
import { InlineError, Meter, ToneChip } from "./bits.tsx";
import { leftText, planName } from "./format.ts";
import {
  isHeld,
  labNotTracked,
  leftShare,
  limitsRead,
  readAgeText,
  windowLabel,
} from "./limits.ts";
import type { Account, Limits, LimitWindow } from "./types.ts";
import { untilText } from "./when.ts";

type When = (at: string) => string;

const stateChip = (
  state: AccountState,
  when: When
): { tone: Tone; text: string } => {
  switch (state.kind) {
    case "available": {
      return { text: "Available", tone: "ok" };
    }
    case "cooling": {
      return { text: `Cooling down until ${when(state.until)}`, tone: "warn" };
    }
    case "off": {
      return { text: "Turned off", tone: "muted" };
    }
    case "sign-in": {
      return { text: "Needs sign-in", tone: "warn" };
    }
    case "unavailable": {
      return { text: "Unavailable", tone: "warn" };
    }
    default: {
      return state satisfies never;
    }
  }
};

const windowNote = (window: LimitWindow, now: number, held: boolean) => {
  if (!held) {
    return "reset since this reading";
  }
  const share = leftShare(window);
  if (share === null) {
    return window.status ?? "no figure";
  }
  return window.resetsAt === undefined
    ? `${leftText(share * 100)} left`
    : `${leftText(share * 100)} left · resets in ${untilText(window.resetsAt, now)}`;
};

const WindowLine = ({
  account,
  window,
  now,
  observedAt,
}: {
  account: Account;
  window: LimitWindow;
  now: number;
  observedAt: string | undefined;
}) => {
  const label = windowLabel(window);
  const held = isHeld(window, now, observedAt);
  const share = leftShare(window);
  return (
    <div className="gateway-ui-window">
      <span className="gateway-ui-window-name">{label}</span>
      {held && share !== null ? (
        <Meter label={`${accountName(account)} ${label} left`} share={share} />
      ) : (
        <span aria-hidden="true" className="gateway-ui-meter" />
      )}
      <span className="gateway-ui-quiet">{windowNote(window, now, held)}</span>
    </div>
  );
};

const noLimitsText = (account: Account) => {
  if (!limitsRead(account.kind)) {
    return labNotTracked;
  }
  return account.limits.observedAt === undefined
    ? "No limit readings yet: it has not answered since the proxy started."
    : "The vendor's last answer carried no limits.";
};

export interface RowActions {
  readonly busy: "toggle" | "remove" | null;
  readonly error: string | null;
  /** The row is from an earlier visit: nothing acts on it before this visit's list is there. */
  readonly locked: boolean;
  readonly onToggle: () => void;
  readonly onRemove: () => void;
  /** Absent for a vendor the proxy cannot sign in to itself. */
  readonly onSignIn?: () => void;
}

const toggleLabel = (enabled: boolean, busy: boolean) => {
  if (busy) {
    return enabled ? "Turning off…" : "Turning on…";
  }
  return enabled ? "Turn off" : "Turn on";
};

const Actions = ({
  account,
  signedOut,
  actions,
}: {
  account: Account;
  signedOut: boolean;
  actions: RowActions;
}) => {
  const disabled = actions.busy !== null || actions.locked;
  return (
    <div className="gateway-ui-actions">
      <Button
        disabled={disabled}
        onClick={actions.onToggle}
        size="sm"
        variant="secondary"
      >
        {account.enabled ? (
          <PowerOff aria-hidden="true" size={16} />
        ) : (
          <Power aria-hidden="true" size={16} />
        )}
        {toggleLabel(account.enabled, actions.busy === "toggle")}
      </Button>
      {actions.onSignIn !== undefined && (
        <Button
          disabled={disabled}
          onClick={actions.onSignIn}
          size="sm"
          variant={signedOut ? "primary" : "secondary"}
        >
          <RotateCw aria-hidden="true" size={16} />
          Sign in again
        </Button>
      )}
      <Button
        disabled={disabled}
        onClick={actions.onRemove}
        size="sm"
        variant="secondary"
      >
        <Trash2 aria-hidden="true" size={16} />
        {actions.busy === "remove" ? "Removing…" : "Remove"}
      </Button>
      {actions.error !== null && <InlineError message={actions.error} />}
    </div>
  );
};

export const AccountRow = ({
  account,
  alike = false,
  now,
  when,
  actions,
  limits,
  resets,
}: {
  account: Account;
  /** Another account of the lab has the same name: its tag tells them apart. */
  alike?: boolean;
  now: number;
  when: When;
  actions: RowActions;
  /** The limits to show when they were read after the proxy's own reading. */
  limits?: Limits | undefined;
  resets?: ReactNode;
}) => {
  const state = accountState(account, now);
  const chip = stateChip(state, when);
  const { observedAt, windows } = limits ?? account.limits;
  const age =
    observedAt === undefined || windows.length === 0
      ? null
      : readAgeText(Date.parse(observedAt), now);
  return (
    <li
      aria-label={
        alike
          ? `${accountName(account)} ${accountTag(account)}`
          : accountName(account)
      }
      className="gateway-ui-account"
      data-state={state.kind}
    >
      <div className="gateway-ui-account-head">
        <div className="gateway-ui-cell">
          <span className="gateway-ui-account-name">
            {accountName(account)}
          </span>
          {alike && (
            <span className="gateway-ui-quiet">{accountTag(account)}</span>
          )}
          {account.plan !== undefined && (
            <span className="gateway-ui-quiet">{planName(account.plan)}</span>
          )}
        </div>
        <ToneChip tone={chip.tone}>{chip.text}</ToneChip>
      </div>
      <div className="gateway-ui-windows">
        {windows.length === 0 && (
          <span className="gateway-ui-quiet">{noLimitsText(account)}</span>
        )}
        {windows.map((window) => (
          <WindowLine
            account={account}
            key={window.name}
            now={now}
            observedAt={observedAt}
            window={window}
          />
        ))}
        {age !== null && (
          <span className="gateway-ui-quiet gateway-ui-window-age">{age}</span>
        )}
      </div>
      {resets}
      {modelCooldowns(account, now).map((cooldown) => (
        <p
          className="gateway-ui-quiet"
          key={`${cooldown.model ?? cooldown.scope}-${cooldown.retryAt}`}
        >
          {cooldown.model ?? "A model"} rests until {when(cooldown.retryAt)}
          {cooldown.reason === "quota"
            ? ": its limit is reached"
            : ` (${cooldown.reason})`}
        </p>
      ))}
      {account.lastError !== undefined && (
        <p className="gateway-ui-last-error">{account.lastError}</p>
      )}
      <Actions
        account={account}
        actions={actions}
        signedOut={state.kind === "sign-in"}
      />
    </li>
  );
};
