// The AWS page in iii's console. The device flow lives in state.ts and its form in sign-in.tsx.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { blockState } from "console-blocks/state";
import { Badge } from "console-blocks/ui/badge";
import { Button } from "console-blocks/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "console-blocks/ui/select";
import { Switch } from "console-blocks/ui/switch";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  PageScroll,
  Private,
  useAtom,
  useAtomRefresh,
  useAtomValue,
  useStanding,
} from "iii-effect-ui/react";
import { useId, useState } from "react";
import { iconAws } from "service-logos/icons";
import { Mark } from "service-logos/mark";

import type { Accounts, AwsAccount, checkAccess } from "../../src/contracts.ts";
import { endingOf, withoutDetails } from "./account-words.ts";
import { SignInCard } from "./sign-in.tsx";
import {
  accounts,
  checkRole,
  markProduction,
  refreshNow,
  saveDefault,
  shownAccounts,
  signInPrompt,
  requiresPerson,
} from "./state.ts";

type CheckResult = typeof checkAccess.output.Type;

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
  if (requiresPerson(failed)) {
    return null;
  }
  if (failed !== undefined) {
    return (
      <output className="aws-ui-check">{withoutDetails(failed.message)}</output>
    );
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
        : `AWS refused a read as ${ran.role} in ${ran.account_name}: ${withoutDetails(text.join(" ")) || "no reason given"}`}
    </output>
  );
};

const AccountRow = ({
  account,
  signIn,
  saved,
  busy,
  ending,
  started,
}: {
  account: AwsAccount;
  signIn: string;
  /** The default role, when the default is in this account. */
  saved: string | undefined;
  busy: boolean;
  /** How its number ends, when another account has its name. */
  ending: string | undefined;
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
  const [checked, check] = useAtom(
    checkRole(`${signIn}/${account.account_id}`)
  );
  return (
    <li className="aws-ui-row">
      <div className="aws-ui-name">
        <strong>{account.account_name}</strong>
        {ending !== undefined && <small>{ending}</small>}
        <small>
          <Private
            of={[account.account_name, ending]
              .filter((part) => part !== undefined)
              .join(" ")}
            value={account.account_id}
            what="account number"
          />
        </small>
        {account.production && <Badge variant="destructive">Production</Badge>}
      </div>
      <div className="aws-ui-controls">
        {account.roles.length > 1 ? (
          <Select
            value={role}
            onValueChange={(value) => {
              setPicked(value ?? undefined);
            }}
          >
            <SelectTrigger
              aria-label={["Role in", account.account_name, ending]
                .filter((part) => part !== undefined)
                .join(" ")}
              size="sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {account.roles.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="aws-ui-role">{role ?? "No role assigned"}</span>
        )}
        {saved !== undefined && saved === role ? (
          <Badge variant="secondary">Default</Badge>
        ) : (
          <Button
            disabled={busy || role === undefined}
            onClick={() => {
              if (role !== undefined) {
                started("default");
                setDefault({
                  account: signIn,
                  aws_account: account.account_id,
                  role,
                });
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
              check({ account: signIn, aws_account: account.account_id, role });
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
            onCheckedChange={(checkedNow) => {
              started("production");
              mark({
                account: signIn,
                aws_account_id: account.account_id,
                production: checkedNow,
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
        refresh({ account: data.sign_in });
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
        <p>
          AWS lists no accounts for this sign-in. Ask your portal administrator
          to assign one, then refresh.
        </p>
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
          {target === null ? (
            "No default: each task names its account and role."
          ) : (
            <>
              Default:{" "}
              {named === undefined ? (
                <Private value={target.account_id} what="account number" />
              ) : (
                [named.account_name, endingOf(named, data.accounts)]
                  .filter((part) => part !== undefined)
                  .join(" ")
              )}{" "}
              · {target.role}
            </>
          )}
        </span>
        {target !== null && (
          <Button
            disabled={busy}
            onClick={() => {
              started("default");
              setDefault({ account: data.sign_in });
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
            signIn={data.sign_in}
            ending={endingOf(account, data.accounts)}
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

const WriteStatus = ({
  last,
  writes,
}: {
  readonly last: Write | undefined;
  readonly writes: Record<Write, AsyncResult.AsyncResult<unknown, Error>>;
}) => {
  const result = last === undefined ? undefined : writes[last];
  if (last === undefined || result === undefined || result.waiting) {
    return null;
  }
  const failed = failureOf(result);
  if (failed !== undefined && !requiresPerson(failed)) {
    return <p role="alert">{withoutDetails(failed.message)}</p>;
  }
  return (
    <output className="sr-only">
      {AsyncResult.isSuccess(result) && DONE[last]}
    </output>
  );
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
  const data = useAtomValue(shownAccounts);
  const prompt = useAtomValue(signInPrompt);
  const { kind } = useStanding(result);
  const { status, errorMessage } = blockState(result, () =>
    withoutDetails(
      failureOf(result)?.message ?? "Couldn't read your AWS accounts."
    )
  );
  return (
    <PageShell className="aws-ui-shell">
      <PageHeader
        description={
          data === undefined ? "Accounts and roles" : `Sign-in ${data.sign_in}`
        }
        icon={<Mark decorative logo={iconAws} size={16} />}
        onClose={onRequestClose}
        title="AWS"
      />
      <PageMain>
        <PageScroll label="AWS">
          {data !== undefined && prompt === undefined && (
            <LastUpdate onRetry={readAgain} result={result} />
          )}
          <Blocks>
            <div className="aws-ui-content">
              <WriteStatus last={last} writes={writes} />
              {prompt !== undefined && (
                <SignInCard
                  prompt={prompt}
                  busy={result.waiting}
                  retry={readAgain}
                />
              )}
              {prompt === undefined && (
                <BlockStateProvider state={status} errorMessage={errorMessage}>
                  <BlockStateRows rows={2} />
                </BlockStateProvider>
              )}
              {AsyncResult.isFailure(result) &&
                data === undefined &&
                prompt === undefined && (
                  <Button
                    className="self-start"
                    disabled={result.waiting}
                    onClick={readAgain}
                    size="sm"
                    variant="secondary"
                  >
                    {result.waiting ? "Trying…" : "Try again"}
                  </Button>
                )}
              {data !== undefined && prompt === undefined && (
                <Listing
                  key={data.sign_in}
                  busy={busy || result.waiting || kind !== "fresh"}
                  data={data}
                  started={setLast}
                />
              )}
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
