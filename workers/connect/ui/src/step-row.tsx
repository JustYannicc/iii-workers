// The row of a service whose own worker signs it in, as the person sees it: its logo and name, one
// status, what to do now (scan a QR code, enter a code, fill a few fields, sign in in the Browser
// panel), and under it each account by who it is. Nothing here calls the engine: every click goes
// to the page through `actions`, which asks before anything is removed. What a step shows is drawn only while it works, and what a person
// types sits in fields nothing in React holds, read once when they press Continue.
import {
  ConnectionRow,
  ConnectionStatusLabel,
} from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { useEffect, useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { ServiceLogo } from "service-logos/react";

import { QUIET } from "./look.ts";
import { QrCode } from "./qr.tsx";
import { SECRET_INPUT_CLASS } from "./secret-field.ts";
import {
  accountLine,
  accountLook,
  accountWho,
  doThis,
  inProgress,
  lastsFor,
  rowLine,
  rowLook,
  runs,
  secondsLeft,
  signInOf,
} from "./steps.ts";
import type { AskedField, Phase, StepAccountRow, StepRow } from "./steps.ts";

/** What a row's buttons ask of the page. */
export interface StepActions {
  readonly start: (account?: string, replace?: boolean) => void;
  readonly answer: (values: Readonly<Record<string, string>>) => void;
  readonly instead: (input: Readonly<Record<string, string>>) => void;
  readonly retry: () => void;
  readonly cancel: () => void;
  /** Remove: asks the person first, unless `again` after a removal its worker did not answer. */
  readonly forget: (account: string, again?: boolean) => void;
  readonly openTab: (tab: string) => void;
}

/** The time now, a second at a time, while something shown runs out. */
const useNow = (running: boolean) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) {
      return;
    }
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, [running]);
  return now;
};

const INPUT_TYPE: Readonly<Record<AskedField["kind"], string>> = {
  code: "text",
  password: "password",
  phone: "tel",
  text: "text",
};

const AUTOCOMPLETE: Readonly<Record<AskedField["kind"], string>> = {
  code: "one-time-code",
  password: "off",
  phone: "tel",
  text: "off",
};

/** The fields a step asks, in native inputs nothing in React holds; read and blanked on Continue. */
const AskForm = ({
  fields,
  name,
  actions,
}: {
  fields: readonly AskedField[];
  name: string;
  actions: StepActions;
}) => {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values: Record<string, string> = {};
    for (const field of fields) {
      const input = form.current?.elements.namedItem(field.name);
      if (input instanceof HTMLInputElement) {
        values[field.name] = input.value.trim();
        input.value = "";
      }
    }
    const empty = fields.find((field) => (values[field.name] ?? "") === "");
    if (empty !== undefined) {
      setProblem(`Fill in ${empty.label}, then press Continue again.`);
      return;
    }
    setProblem(null);
    actions.answer(values);
  };
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={submit}
      ref={form}
    >
      {fields.map((field) => (
        <div className="flex flex-col gap-2" key={field.name}>
          <label
            className="text-sm font-medium"
            htmlFor={`${id}-${field.name}`}
          >
            {field.label}
          </label>
          <input
            autoComplete={AUTOCOMPLETE[field.kind]}
            className={SECRET_INPUT_CLASS}
            id={`${id}-${field.name}`}
            inputMode={field.kind === "phone" ? "tel" : undefined}
            name={field.name}
            type={INPUT_TYPE[field.kind]}
          />
        </div>
      ))}
      {problem !== null && <p className={QUIET}>{problem}</p>}
      <div>
        <Button
          aria-label={`Continue signing in to ${name}`}
          size="sm"
          type="submit"
        >
          Continue
        </Button>
      </div>
    </form>
  );
};

/** What the row shows while its sign-in waits for the person, or why it stopped. */
const StepPanel = ({
  phase,
  name,
  actions,
}: {
  phase: Phase;
  name: string;
  actions: StepActions;
}) => {
  const shown = phase.kind === "qr" || phase.kind === "code";
  const now = useNow(shown);
  const what = doThis(phase, name);
  if (phase.kind === "idle") {
    return null;
  }
  if (
    phase.kind === "stopped" ||
    phase.kind === "elsewhere" ||
    phase.kind === "away"
  ) {
    return (
      <output className="bg-muted flex flex-col gap-2 rounded-lg px-3 py-2 text-sm">
        <span className="text-pretty">{phase.why}</span>
      </output>
    );
  }
  const left = shown ? lastsFor(phase.expiresAt, now) : undefined;
  const live = shown && secondsLeft(phase.expiresAt, now) > 0;
  return (
    // ph-no-capture: a console that records sessions leaves out what a step shows or asks.
    <div className="ph-no-capture flex flex-col gap-3 rounded-lg border p-3">
      {what !== undefined && <p className="text-sm text-pretty">{what}</p>}
      {phase.kind === "qr" && live && (
        <QrCode data={phase.data} label={`QR code to sign in to ${name}`} />
      )}
      {phase.kind === "code" && live && (
        <p
          aria-label={`Code to sign in to ${name}`}
          className="font-mono text-2xl font-semibold tracking-widest break-all"
        >
          {phase.code}
        </p>
      )}
      {left !== undefined && <p className={QUIET}>{left}</p>}
      {phase.kind === "ask" && (
        <AskForm actions={actions} fields={phase.fields} name={name} />
      )}
      {phase.kind === "browser" && (
        <div>
          <Button
            onClick={() => {
              actions.openTab(phase.tab);
            }}
            size="sm"
            variant="outline"
          >
            Open the Browser panel
          </Button>
        </div>
      )}
      {(phase.kind === "qr" || phase.kind === "code") &&
        phase.instead !== undefined && (
          <div>
            <Button
              onClick={() => {
                if (phase.instead !== undefined) {
                  actions.instead(phase.instead.input);
                }
              }}
              size="sm"
              variant="ghost"
            >
              {phase.instead.label}
            </Button>
          </div>
        )}
    </div>
  );
};

/** The row's buttons: the one thing to do next. */
const RowActions = ({
  row,
  phase,
  actions,
}: {
  row: StepRow;
  phase: Phase;
  actions: StepActions;
}) => {
  if (inProgress(phase)) {
    return (
      <>
        {phase.kind === "away" && (
          <Button
            onClick={() => {
              actions.retry();
            }}
            size="sm"
          >
            Try again
          </Button>
        )}
        <Button
          aria-label={`Cancel signing in to ${row.name}`}
          onClick={() => {
            actions.cancel();
          }}
          size="sm"
          variant="outline"
        >
          Cancel
        </Button>
      </>
    );
  }
  if (phase.kind === "elsewhere") {
    return (
      <Button
        onClick={() => {
          actions.start(phase.account, true);
        }}
        size="sm"
      >
        Start here instead
      </Button>
    );
  }
  if (phase.kind === "away") {
    return (
      <Button
        onClick={() => {
          actions.retry();
        }}
        size="sm"
      >
        Try again
      </Button>
    );
  }
  if (!runs(row)) {
    return null;
  }
  const first = row.accounts.length === 0;
  // A network that keeps one account offers no other while one is there.
  if (!first && row.accounts_kept === "one") {
    return null;
  }
  return (
    <Button
      onClick={() => {
        actions.start();
      }}
      size="sm"
      variant={first ? "default" : "outline"}
    >
      {first ? `Connect ${row.name}` : `Add another ${row.name} account`}
    </Button>
  );
};

/** One account: who it is, its state, why it needs the person, and what can be done with it. */
const AccountLine = ({
  row,
  account,
  busy,
  problem,
  actions,
}: {
  row: StepRow;
  account: StepAccountRow;
  busy: boolean;
  problem: string | undefined;
  actions: StepActions;
}) => {
  const running = runs(row);
  const look = accountLook(account, running);
  const who = accountWho(account, row.name);
  // A live login is never replaced: a connected account is removed, then signed in.
  const mayStart = running && account.status !== "connected";
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-0 flex-1 basis-40 text-sm font-medium break-words">
          {accountLine(account, row.name, running)}
        </span>
        <ConnectionStatusLabel label={look.label} status={look.status} />
        <div className="flex flex-wrap gap-2">
          {mayStart && (
            <Button
              aria-label={`Sign ${who} in again`}
              disabled={busy}
              onClick={() => {
                actions.start(account.account);
              }}
              size="sm"
            >
              Sign in again
            </Button>
          )}
          <Button
            aria-label={`Remove ${who}`}
            onClick={() => {
              actions.forget(account.account);
            }}
            size="sm"
            variant="ghost"
          >
            Remove
          </Button>
        </div>
      </div>
      {account.reason !== undefined && (
        <p className={QUIET}>{account.reason}</p>
      )}
      {problem !== undefined && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className={`${QUIET} min-w-0 flex-1 basis-48`}>{problem}</p>
          <Button
            aria-label={`Try removing ${who} again`}
            onClick={() => {
              actions.forget(account.account, true);
            }}
            size="sm"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      )}
    </li>
  );
};

export const StepServiceRow = ({
  row,
  phase,
  problems,
  actions,
}: {
  row: StepRow;
  phase: Phase;
  /** Why removing an account did not go through, by account. */
  problems: Readonly<Record<string, string>>;
  actions: StepActions;
}) => {
  const look = rowLook(row, phase);
  const line = rowLine(row, phase);
  const busy = inProgress(phase);
  const panel = phase.kind !== "idle";
  const tab = phase.kind === "browser" ? phase.tab : undefined;
  const { openTab } = actions;
  // The tab opens beside the page as soon as the step names it.
  useEffect(() => {
    if (tab !== undefined) {
      openTab(tab);
    }
  }, [openTab, tab]);
  return (
    <li>
      <ConnectionRow
        actions={<RowActions actions={actions} phase={phase} row={row} />}
        className="pt-4 pb-3"
        logo={
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
            <ServiceLogo
              decorative
              name={row.name}
              service={row.id}
              size={24}
            />
          </span>
        }
        name={<h3 className="inline text-sm font-medium">{row.name}</h3>}
        status={look.status}
        statusLabel={look.label}
      >
        {line !== undefined && <p className={QUIET}>{line}</p>}
      </ConnectionRow>
      {(row.accounts.length > 0 || panel) && (
        <div className="flex flex-col gap-2 pb-4 @md:pl-13">
          {panel && (
            <StepPanel actions={actions} name={row.name} phase={phase} />
          )}
          {row.accounts.length > 0 && (
            <ul className="flex flex-col divide-y rounded-lg border">
              {row.accounts.map((account) => (
                <AccountLine
                  account={account}
                  actions={actions}
                  busy={busy || signInOf(phase) !== undefined}
                  key={account.account}
                  problem={problems[account.account]}
                  row={row}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
};
