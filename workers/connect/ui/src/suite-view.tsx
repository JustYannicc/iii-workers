// One suite: its name and services, a card with each account, its state and what can be done
// with it, and connecting the first account or another one. Every click hands an Action to the
// page, which opens the sign-in in a tab of its own; nothing here calls the engine.
import {
  Badge,
  Button,
  Card,
  Chip,
  Input,
  useConfirm,
} from "@iii-dev/console-ui";
import { ExternalLink, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { AppNeeded } from "./app-needed.tsx";
import type { AppControls, AppInput } from "./app-needed.tsx";
import { InputForm, KeyForm } from "./give.tsx";
import type { InputValue, KeyInput, SecretField } from "./give.tsx";
import { ImportAccount } from "./import-account.tsx";
import { AccountMenu } from "./manage.tsx";
import type { Manage } from "./manage.tsx";
import { tidyName } from "./suites.ts";
import type { AccountRow, Action, InputRow, SuiteRow } from "./suites.ts";

export type Start = (suite: SuiteRow, action: Action) => void;

/** The console's controls the app form is drawn with. */
const APP_CONTROLS: AppControls = { Button, Input };

/** What the page does with what a suite still needs, given on the page. */
export interface Give {
  readonly field: SecretField;
  readonly saveApp: (suite: SuiteRow, app: AppInput) => void;
  readonly linkKey: (suite: SuiteRow, key: KeyInput) => void;
  readonly giveInput: (
    suite: SuiteRow,
    account: string,
    input: InputRow,
    value: InputValue
  ) => void;
  readonly forgetInput: (
    suite: SuiteRow,
    account: string,
    input: InputRow
  ) => void;
}

/** An account's inputs: what each service asks of the person, given or not, with its form. */
const Inputs = ({
  row,
  suite,
  give,
}: {
  row: AccountRow;
  suite: SuiteRow;
  give: Give;
}) => {
  const { confirm, dialog } = useConfirm();
  const forget = async (input: InputRow) => {
    const sure = await confirm({
      confirmLabel: "Forget",
      description: `Connect deletes what you gave for ${row.account}. Requests that need it are refused until you give it again.`,
      title: `Forget ${input.label}?`,
      tone: "danger",
    });
    if (sure) {
      give.forgetInput(suite, row.account, input);
    }
  };
  return (
    <>
      {dialog}
      <ul className="connect-ui-inputs">
        {row.inputs.map((input) => (
          <li
            className="connect-ui-input"
            key={`${input.service}:${input.name}`}
          >
            <div className="connect-ui-account-head">
              <span>
                {input.label}
                {suite.services.length > 1 ? ` · ${input.serviceName}` : ""}
              </span>
              <Badge variant={input.given ? "ok" : "warn"}>
                {input.given ? "Given" : "Not given"}
              </Badge>
              {input.given && (
                <Button
                  aria-label={`Forget ${input.label} for ${row.account}`}
                  onClick={() => {
                    void forget(input);
                  }}
                  size="sm"
                  variant="secondary"
                >
                  Forget
                </Button>
              )}
            </div>
            {input.once && (
              <p className="connect-ui-quiet">
                Used once: connect forgets it after the first request that
                carries it goes through.
              </p>
            )}
            <InputForm
              account={row.account}
              field={give.field}
              input={input}
              onGive={(value) => {
                give.giveInput(suite, row.account, input, value);
              }}
            />
          </li>
        ))}
      </ul>
    </>
  );
};

/** The first account of a suite: what to do next, in one sentence, and the way to do it. */
const NoAccount = ({
  suite,
  give,
  onStart,
}: {
  suite: SuiteRow;
  give: Give;
  onStart: Start;
}) => {
  // Nobody can connect it yet: what it waits for, and no form.
  if (suite.notYet !== undefined) {
    return (
      <div className="connect-ui-account connect-ui-account-none">
        <span className="connect-ui-quiet">
          Not connectable yet. {suite.notYet}
        </span>
      </div>
    );
  }
  if (suite.needsApp !== undefined) {
    return null;
  }
  if (suite.keyHere !== undefined) {
    return (
      <div className="connect-ui-account connect-ui-account-none-key">
        <span className="connect-ui-quiet">
          {suite.keyHere.site === undefined
            ? `No key linked yet. Give a ${suite.name} API key to connect it.`
            : `No key linked yet. Give the ${suite.keyHere.site} and a ${suite.name} key to connect it.`}
        </span>
        {suite.keyHere.saved === true && (
          <div className="connect-ui-add-row">
            <span className="connect-ui-note">
              You saved a {suite.name} key here before, and it is not connected
              yet.
            </span>
            <Button
              onClick={() => {
                give.linkKey(suite, {});
              }}
              size="sm"
              variant="primary"
            >
              Connect the saved key
            </Button>
          </div>
        )}
        {suite.keyHere.savedUnusable === true && (
          <span className="connect-ui-note">
            You saved a {suite.name} key here before, but it cannot be reused
            here: connect sends a key only to where it was given. Paste it
            again.
          </span>
        )}
        <KeyForm
          onLink={(key) => {
            give.linkKey(suite, key);
          }}
          suite={suite}
        />
      </div>
    );
  }
  // A web account's sign-in that cannot start now: why, and no button that cannot work.
  if (suite.cannotStart !== undefined) {
    return (
      <div className="connect-ui-account connect-ui-account-none">
        <span className="connect-ui-quiet">
          Cannot connect right now. {suite.cannotStart}
        </span>
      </div>
    );
  }
  return (
    <div className="connect-ui-account connect-ui-account-none">
      <span className="connect-ui-quiet">
        {suite.takes === "key"
          ? "No key linked yet. Connect opens the form that takes it."
          : "No account connected yet. Connect one so your workers can act as it."}
      </span>
      <Button
        onClick={() => {
          onStart(suite, suite.connect);
        }}
        size="sm"
        variant="primary"
      >
        <NewTab />
        {suite.signInWith === undefined
          ? `Connect ${suite.name}`
          : `Sign in with ${suite.signInWith}`}
      </Button>
    </div>
  );
};

const NewTab = () => <ExternalLink aria-hidden="true" size={16} />;

const AccountItem = ({
  row,
  suite,
  onStart,
  give,
  manage,
}: {
  row: AccountRow;
  suite: SuiteRow;
  onStart: Start;
  give: Give;
  manage: Manage;
}) => (
  <li className="connect-ui-account">
    <div className="connect-ui-account-head">
      <div className="connect-ui-account-id">
        <span className="connect-ui-account-name">{row.account}</span>
        {row.isDefault && <Badge>Default</Badge>}
        <Badge variant={row.needsPerson ? "warn" : "ok"}>
          {row.needsPerson ? "Needs sign-in" : "Connected"}
        </Badge>
        {row.labels.map((label) => (
          <Chip key={label}>{label}</Chip>
        ))}
      </div>
      <div className="connect-ui-actions">
        {row.turnOn.map((service) => (
          <Button
            aria-label={`Turn on ${service.name} for the ${suite.name} account ${row.account}`}
            key={service.service}
            onClick={() => {
              onStart(suite, service.action);
            }}
            size="sm"
            variant="secondary"
          >
            <NewTab />
            Turn on {service.name}
          </Button>
        ))}
        {suite.cannotStart === undefined && (
          <Button
            aria-label={`Reconnect the ${suite.name} account ${row.account}`}
            onClick={() => {
              onStart(suite, row.again);
            }}
            size="sm"
            variant={row.needsPerson ? "primary" : "secondary"}
          >
            <NewTab />
            {suite.signInWith !== undefined && row.needsPerson
              ? "Sign in again"
              : "Reconnect"}
          </Button>
        )}
        <AccountMenu manage={manage} row={row} suite={suite} />
      </div>
    </div>
    {row.details.length > 0 && (
      <p className="connect-ui-quiet">
        {row.details
          .map(({ label, value }) => `${label}: ${value}`)
          .join(" · ")}
      </p>
    )}
    {suite.readBy !== undefined && (
      <p className="connect-ui-quiet">
        Its key is read by its own worker, {suite.readBy}, and by no other.
      </p>
    )}
    <p className="connect-ui-who">
      {row.who}
      {suite.services.length > 1 && row.on.length > 0
        ? ` · ${row.on.join(", ")}`
        : ""}
    </p>
    {row.note !== undefined && <p className="connect-ui-note">{row.note}</p>}
    {row.inputs.length > 0 && <Inputs give={give} row={row} suite={suite} />}
  </li>
);

/** Why a name typed for another account cannot be used, if it cannot. */
const whyNotName = (suite: SuiteRow, account: string) => {
  if (account === "") {
    return "Give it a name, such as work or personal.";
  }
  return suite.accounts.some((row) => row.account === account)
    ? `${account} is here already. Use Reconnect beside it.`
    : null;
};

/** Another account of a suite the console can sign in by itself: the person names it first. */
const NameAnother = ({
  suite,
  onStart,
  beside,
}: {
  suite: SuiteRow;
  onStart: Start;
  /** What sits beside the button while the form is closed. */
  beside: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const opener = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  // Closing the form gives focus back to the button that opened it.
  useEffect(() => {
    if (wasOpen.current && !open) {
      opener.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);
  const [first] = suite.services;
  if (!open || first === undefined) {
    return (
      <div className="connect-ui-add">
        <Button
          aria-label={`Add another ${suite.name} account`}
          onClick={() => {
            setOpen(true);
          }}
          ref={opener}
          size="sm"
          variant="secondary"
        >
          <Plus aria-hidden="true" size={16} />
          Add another account
        </Button>
        {beside}
      </div>
    );
  }
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const account = tidyName(name);
    const why = whyNotName(suite, account);
    setProblem(why);
    if (why !== null) {
      return;
    }
    setOpen(false);
    setName("");
    onStart(suite, {
      input: { account, service: first.id },
      kind: "sign-in",
    });
  };
  return (
    <form className="connect-ui-add connect-ui-add-open" onSubmit={submit}>
      <label className="connect-ui-label" htmlFor={field}>
        Name for the new {suite.name} account
      </label>
      <div className="connect-ui-add-row">
        <Input
          aria-describedby={problem === null ? undefined : `${field}-problem`}
          aria-invalid={problem !== null}
          autoFocus
          id={field}
          onChange={setName}
          placeholder="work"
          value={name}
        />
        <Button
          aria-label={`Connect the new ${suite.name} account`}
          size="sm"
          type="submit"
          variant="primary"
        >
          <NewTab />
          Connect
        </Button>
        <Button
          onClick={() => {
            setOpen(false);
            setProblem(null);
          }}
          size="sm"
          variant="secondary"
        >
          Cancel
        </Button>
      </div>
      {problem !== null && (
        <p className="connect-ui-error" id={`${field}-problem`} role="alert">
          {problem}
        </p>
      )}
    </form>
  );
};

/** Another account: named here, or on the sign-in page; or one signed in elsewhere, brought in. */
/** Another key, given right here on the row: the same one step as the first. */
const AnotherKey = ({ suite, give }: { suite: SuiteRow; give: Give }) => {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div className="connect-ui-add">
        <Button
          aria-label={`Add another ${suite.name} account`}
          onClick={() => {
            setOpen(true);
          }}
          size="sm"
          variant="secondary"
        >
          <Plus aria-hidden="true" size={16} />
          Add another account
        </Button>
      </div>
    );
  }
  return (
    <div className="connect-ui-add">
      <KeyForm
        onLink={(key) => {
          give.linkKey(suite, key);
        }}
        suite={suite}
      />
    </div>
  );
};

const AddAccount = ({
  suite,
  give,
  manage,
  onStart,
}: {
  suite: SuiteRow;
  give: Give;
  manage: Manage;
  onStart: Start;
}) => {
  const bringIn = <ImportAccount manage={manage} suite={suite} />;
  if (suite.cannotStart !== undefined) {
    return null;
  }
  if (suite.accounts.length === 0) {
    return suite.importHere === undefined ? null : (
      <div className="connect-ui-add">{bringIn}</div>
    );
  }
  if (suite.keyHere !== undefined) {
    return <AnotherKey give={give} suite={suite} />;
  }
  if (suite.canName) {
    return <NameAnother beside={bringIn} onStart={onStart} suite={suite} />;
  }
  return (
    <div className="connect-ui-add">
      <Button
        aria-label={`Add another ${suite.name} account`}
        onClick={() => {
          onStart(suite, suite.connect);
        }}
        size="sm"
        variant="secondary"
      >
        <NewTab />
        Add another account
      </Button>
      {bringIn}
    </div>
  );
};

export const SuiteView = ({
  suite,
  waiting,
  problem,
  give,
  manage,
  onStart,
  onStopWaiting,
  onContinue,
}: {
  suite: SuiteRow;
  waiting: boolean;
  problem: string | null;
  give: Give;
  manage: Manage;
  onStart: Start;
  onStopWaiting: (suite: SuiteRow) => void;
  /** For a web account signing in in iii's Browser panel: Continue, as the panel's banner. */
  onContinue?: () => void;
}) => {
  const heading = useId();
  const servicesText = suite.services.map((service) => service.name).join(", ");
  return (
    <section aria-labelledby={heading} className="connect-ui-suite">
      <div className="connect-ui-suite-head">
        <h3 className="connect-ui-suite-name" id={heading}>
          {suite.name}
        </h3>
        {servicesText !== suite.name && (
          <span className="connect-ui-quiet">{servicesText}</span>
        )}
        {suite.notYet !== undefined && (
          <Badge variant="default">Not connectable yet</Badge>
        )}
        {suite.notYet === undefined && suite.needsApp !== undefined && (
          <Badge variant="warn">Needs an app</Badge>
        )}
      </div>
      <Card>
        {suite.notYet === undefined && (
          <AppNeeded
            controls={APP_CONTROLS}
            onSave={(app) => {
              give.saveApp(suite, app);
            }}
            suite={suite}
          />
        )}
        {suite.accounts.length === 0 ? (
          <NoAccount give={give} onStart={onStart} suite={suite} />
        ) : (
          <ul className="connect-ui-account-list">
            {suite.accounts.map((row) => (
              <AccountItem
                give={give}
                key={row.account}
                manage={manage}
                onStart={onStart}
                row={row}
                suite={suite}
              />
            ))}
          </ul>
        )}
        {suite.cannotStart !== undefined && suite.accounts.length > 0 && (
          <p className="connect-ui-note connect-ui-inset">
            Cannot sign in right now. {suite.cannotStart}
          </p>
        )}
        {waiting && (
          <div className="connect-ui-waiting">
            <span>
              {onContinue === undefined
                ? "Finish in the tab that opened. This page updates when you are done."
                : "Sign in in the Browser panel, then press Continue."}
            </span>
            {onContinue !== undefined && (
              <Button
                aria-label={`Continue the ${suite.name} sign-in`}
                onClick={onContinue}
                size="sm"
                variant="primary"
              >
                Continue
              </Button>
            )}
            <Button
              aria-label={`Stop waiting for the ${suite.name} sign-in`}
              onClick={() => {
                onStopWaiting(suite);
              }}
              size="sm"
              variant="secondary"
            >
              Stop waiting
            </Button>
          </div>
        )}
        {problem !== null && (
          <p className="connect-ui-error connect-ui-inset" role="alert">
            {problem}
          </p>
        )}
        {suite.notYet === undefined && (
          <AddAccount
            give={give}
            manage={manage}
            onStart={onStart}
            suite={suite}
          />
        )}
      </Card>
    </section>
  );
};
