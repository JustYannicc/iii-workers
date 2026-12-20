// The "AWS" page: the accounts and roles a sign-in may use, the default, the production marks and
// a check that a role works. Components are iii's own; state is the atoms in state.ts.
import {
  Badge,
  Button,
  EmptyState,
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
  Select,
  Skeleton,
  StatusPanel,
  Switch,
} from "@iii-dev/console-ui";
import type { LiveAnnouncement, PageRenderProps } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { Cloud, KeyRound } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { Accounts, AwsAccount, checkAccess } from "../../src/contracts.ts";
import {
  accounts,
  checkRole,
  markProduction,
  refreshNow,
  saveDefault,
} from "./state.ts";

type CheckResult = typeof checkAccess.output.Type;

const messageOf = (failure: Error) => failure.message;

/** A failure in words, or nothing while there is none. */
const failureOf = <A, E extends Error>(result: AsyncResult.AsyncResult<A, E>) =>
  Option.getOrUndefined(Option.map(AsyncResult.error(result), messageOf));

/** The writes a person starts on the page, and what a screen reader hears when one goes through. */
type Write = "default" | "production" | "refresh";
const DONE: Record<Write, string> = {
  default: "Default saved",
  production: "Production mark saved",
  refresh: "Accounts read again from AWS",
};

/** Tells the page which write a person started last, so only its outcome is shown. */
type Started = (write: Write) => void;

/** A row's check: its failure when the last check failed, else its answer, never an older one. */
const CheckLine = ({
  checked,
}: {
  checked: AsyncResult.AsyncResult<CheckResult, Error>;
}) => {
  if (checked.waiting) {
    return null;
  }
  const failed = failureOf(checked);
  if (failed !== undefined) {
    return <output className="aws-ui-check">{failed}</output>;
  }
  const answered = AsyncResult.value(checked);
  if (Option.isNone(answered)) {
    return null;
  }
  const { ran, text, works } = answered.value;
  return (
    <output className="aws-ui-check">
      {works
        ? `Works: AWS ran a read as ${ran.role} in ${ran.account_name}.`
        : `AWS refused a read as ${ran.role} in ${ran.account_name}: ${text.join(" ") || "no reason given"}`}
    </output>
  );
};

const AccountRow = ({
  account,
  saved,
  busy,
  started,
}: {
  account: AwsAccount;
  /** The default role, when the default is in this account. */
  saved: string | undefined;
  busy: boolean;
  started: Started;
}) => {
  const [picked, setPicked] = useState<string | undefined>(
    saved ?? account.roles[0]
  );
  // A default saved here, elsewhere (another tab) or by an agent becomes the role shown; one taken
  // away leaves the person's pick as it is.
  const [seen, setSeen] = useState(saved);
  if (saved !== seen) {
    setSeen(saved);
    if (saved !== undefined) {
      setPicked(saved);
    }
  }
  const markId = useId();
  const role =
    picked !== undefined && account.roles.includes(picked)
      ? picked
      : account.roles[0];
  const [, setDefault] = useAtom(saveDefault);
  const [, mark] = useAtom(markProduction);
  const [checked, check] = useAtom(checkRole(account.account_id));
  return (
    <li className="aws-ui-row">
      <div className="aws-ui-name">
        <strong>{account.account_name}</strong>
        <small>{account.account_id}</small>
        {account.production && <Badge variant="warn">Production</Badge>}
      </div>
      <div className="aws-ui-controls">
        {account.roles.length > 1 ? (
          <Select
            onChange={setPicked}
            options={account.roles.map((name) => ({
              label: name,
              value: name,
            }))}
            value={role}
          />
        ) : (
          <span className="aws-ui-role">{role ?? "No role assigned"}</span>
        )}
        {saved !== undefined && saved === role ? (
          <Badge variant="ok">Default</Badge>
        ) : (
          <Button
            disabled={busy || role === undefined}
            onClick={() => {
              if (role !== undefined) {
                started("default");
                setDefault({ aws_account: account.account_id, role });
              }
            }}
            size="sm"
            variant="secondary"
          >
            Set default
          </Button>
        )}
        <Button
          disabled={busy || checked.waiting || role === undefined}
          onClick={() => {
            if (role !== undefined) {
              check({ aws_account: account.account_id, role });
            }
          }}
          size="sm"
          variant="secondary"
        >
          {checked.waiting ? "Checking…" : "Check access"}
        </Button>
        <span className="aws-ui-mark">
          <Switch
            checked={account.production}
            disabled={busy}
            id={markId}
            onChange={(event) => {
              started("production");
              mark({
                aws_account_id: account.account_id,
                production: event.target.checked,
              });
            }}
          />
          <label htmlFor={markId}>Production</label>
        </span>
      </div>
      <CheckLine checked={checked} />
    </li>
  );
};

const Listing = ({
  data,
  busy,
  started,
}: {
  data: Accounts;
  busy: boolean;
  started: Started;
}) => {
  const [, setDefault] = useAtom(saveDefault);
  const [refreshed, refresh] = useAtom(refreshNow);
  const refreshButton = (
    <Button
      disabled={busy}
      onClick={() => {
        started("refresh");
        refresh({});
      }}
      size="sm"
      variant="secondary"
    >
      {refreshed.waiting ? "Refreshing…" : "Refresh from AWS"}
    </Button>
  );
  if (data.accounts.length === 0) {
    return (
      <>
        <EmptyState
          description="AWS lists no accounts for this sign-in. Ask whoever runs your access portal to assign you one, then refresh."
          icon={KeyRound}
          title="No AWS accounts"
        />
        {refreshButton}
      </>
    );
  }
  const target = data.default;
  const named = data.accounts.find(
    (each) => each.account_id === target?.account_id
  );
  return (
    <>
      <div className="aws-ui-bar">
        <span>
          {target === null
            ? "No default: each task names its account and role."
            : `Default: ${named?.account_name ?? target.account_id} · ${target.role}`}
        </span>
        {target !== null && (
          <Button
            disabled={busy}
            onClick={() => {
              started("default");
              setDefault({});
            }}
            size="sm"
            variant="ghost"
          >
            Clear default
          </Button>
        )}
        {refreshButton}
      </div>
      <ul aria-label="AWS accounts" className="aws-ui-list">
        {data.accounts.map((account) => (
          <AccountRow
            account={account}
            busy={busy}
            key={account.account_id}
            saved={
              target?.account_id === account.account_id
                ? target.role
                : undefined
            }
            started={started}
          />
        ))}
      </ul>
      <p className="aws-ui-quiet">
        No script is run from here, whatever is allowed: you run one yourself in
        AWS, as the role. Production marks follow the account id, so a rename
        keeps them.
      </p>
    </>
  );
};

/** What a screen reader hears when the last write settles: done politely, a failure at once. */
const useAnnouncement = (
  last: Write | undefined,
  result: AsyncResult.AsyncResult<unknown, Error> | undefined
) => {
  const [said, setSaid] = useState<LiveAnnouncement | null>(null);
  const seq = useRef(0);
  const settled =
    result === undefined || result.waiting ? undefined : result._tag;
  useEffect(() => {
    if (last === undefined || result === undefined || settled === undefined) {
      return;
    }
    const failed = failureOf(result);
    if (settled === "Initial") {
      return;
    }
    seq.current += 1;
    setSaid({
      seq: seq.current,
      text: failed ?? DONE[last],
      urgency: failed === undefined ? "polite" : "assertive",
    });
  }, [last, result, settled]);
  return said;
};

export const AwsPage = ({ onRequestClose }: PageRenderProps) => {
  const result = useAtomValue(accounts);
  const readAgain = useAtomRefresh(accounts);
  const writes: Record<Write, AsyncResult.AsyncResult<unknown, Error>> = {
    default: useAtomValue(saveDefault),
    production: useAtomValue(markProduction),
    refresh: useAtomValue(refreshNow),
  };
  const [last, setLast] = useState<Write | undefined>(undefined);
  const busy = Object.values(writes).some((each) => each.waiting);
  const lastResult = last === undefined ? undefined : writes[last];
  const failed =
    lastResult === undefined || lastResult.waiting
      ? undefined
      : failureOf(lastResult);
  const said = useAnnouncement(last, lastResult);
  const listed = AsyncResult.value(result);
  return (
    <PageShell className="aws-ui-shell">
      <PageHeader
        description={Option.match(listed, {
          onNone: () => "Accounts and roles",
          onSome: (data) => `Sign-in ${data.sign_in}`,
        })}
        icon={<Cloud />}
        onClose={onRequestClose}
        title="AWS"
      />
      <PageMain>
        <PageScroll>
          <div className="aws-ui-content">
            {failed !== undefined && (
              <StatusPanel
                detail={failed}
                headline="That didn't go through."
                variant="warn"
              />
            )}
            {AsyncResult.isFailure(result) && (
              <StatusPanel
                action={
                  <Button
                    disabled={result.waiting}
                    onClick={readAgain}
                    size="sm"
                    variant="secondary"
                  >
                    {result.waiting ? "Trying…" : "Try again"}
                  </Button>
                }
                detail={failureOf(result) ?? "No answer."}
                headline={
                  Option.isSome(listed)
                    ? "Couldn't read your AWS accounts again; this is the last list."
                    : "Couldn't read your AWS accounts. Connect AWS on connect's page if it isn't connected yet."
                }
                variant="alert"
              />
            )}
            {Option.isSome(listed) && (
              <Listing busy={busy} data={listed.value} started={setLast} />
            )}
            {Option.isNone(listed) && !AsyncResult.isFailure(result) && (
              <div aria-busy="true" className="aws-ui-loading">
                <Skeleton className="aws-ui-skeleton" />
                <Skeleton className="aws-ui-skeleton" />
              </div>
            )}
          </div>
        </PageScroll>
      </PageMain>
      <LiveRegion announcement={said} />
    </PageShell>
  );
};
