// The checklist a sign-in to a suite of several services starts from: everything ticked, what the
// person does not want for this account taken out, and one button to the provider. The same sheet
// adds what an account lacks, and changes what it leaves out. It shows where the sign-in goes
// before it does, so pressing the button is the confirmation and no second question follows.
import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useAtomValue } from "iii-effect-ui/react";
import { useId, useState } from "react";
import type { ComponentProps } from "react";

import type { Start } from "./actions.ts";
import { whyNotName } from "./add-account.tsx";
import {
  chosenInput,
  leftOutOf,
  likelyRefused,
  namesIn,
  startsTicked,
  ticksAgain,
  without,
} from "./choices.ts";
import { ConnectionLogo } from "./connection-logo.tsx";
import { QUIET, accountTitle } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { confirmationFor } from "./redirect-confirmation.ts";
import { ContinueButtons, sentPrivately } from "./sign-in-buttons.tsx";
import { signInReview } from "./state.ts";
import { tidyName } from "./suites.ts";
import type {
  AccountRow,
  Action,
  Mutable,
  ProviderReview,
  ServiceChoice,
  SignInInput,
  SuiteRow,
} from "./suites.ts";

/**
 * Where the sign-in for `input` would go, as connect says now: undefined until it has answered for
 * exactly this input, and for one that cannot be sent yet.
 */
const useReview = (
  input: SignInInput | undefined
): ProviderReview | undefined =>
  useAtomValue(signInReview(input === undefined ? "" : JSON.stringify(input)));

/**
 * A sign-in whose destination the person has seen: it opens with no further question. Only for a
 * review ReviewLines draws beside the button that starts it.
 */
const seen = (
  input: SignInInput,
  review: ProviderReview | undefined
): Action => {
  const action: Mutable<Action> = { input, kind: "sign-in" };
  if (review !== undefined) {
    action.first = review;
    action.confirmed = true;
  }
  return action;
};

/** What the person confirms by going on: where it goes, with which app, and what moved. */
const ReviewLines = ({
  suite,
  review,
}: {
  suite: SuiteRow;
  review: ProviderReview | undefined;
}) => {
  if (review === undefined) {
    return null;
  }
  return (
    <div className={`flex flex-col gap-1 ${QUIET}`}>
      <p className="[overflow-wrap:anywhere]">
        You sign in at {review.address} with the app {review.client}
        {suite.accounts.length > 0 &&
          `, for the account called ${review.account}`}
        .
      </p>
      {review.moves.map(({ name, from, to }) => (
        <p className="[overflow-wrap:anywhere]" key={`${name} ${from}`}>
          {name} moved from {from} to {to}.
        </p>
      ))}
      {confirmationFor(suite.id, review) !== undefined && (
        // Always said, remembered or not: pressing the button is the only question there is.
        <p className="[overflow-wrap:anywhere]">
          The app must allow this exact address to return to: {review.callback}
        </p>
      )}
    </div>
  );
};

const ServiceLine = ({
  service,
  suite,
  checked,
  fixed,
  onChange,
}: {
  service: ServiceChoice;
  suite: SuiteRow;
  checked: boolean;
  /** On already: shown ticked, and turned off only by removing the account. */
  fixed: boolean;
  onChange: (checked: boolean) => void;
}) => {
  const id = useId();
  const notes = [
    fixed ? "On already" : undefined,
    service.about,
    service.limitedTo,
    service.knownLimit,
    service.untickedBecause,
    service.sendsTo === undefined
      ? undefined
      : `Sends this account's access to ${service.sendsTo}, which is not ${suite.name}'s own address`,
  ].filter((note) => note !== undefined);
  return (
    <li className="flex items-start gap-3 py-2">
      <input
        aria-describedby={notes.length === 0 ? undefined : `${id}-notes`}
        checked={checked}
        className="mt-1 size-4 shrink-0"
        disabled={fixed}
        id={id}
        onChange={(event) => {
          onChange(event.currentTarget.checked);
        }}
        type="checkbox"
      />
      <span className="mt-0.5 shrink-0">
        <ConnectionLogo decorative service={service.id} size={16} />
      </span>
      <span className="flex min-w-0 flex-col">
        <label className="text-sm font-medium" htmlFor={id}>
          {service.name}
        </label>
        {notes.length > 0 && (
          <span className={QUIET} id={`${id}-notes`}>
            {notes.join(". ")}.
          </span>
        )}
      </span>
    </li>
  );
};

/** The services of a suite to tick, those the account has on ticked and fixed. */
const ServiceChecklist = ({
  suite,
  row,
  ticked,
  onChange,
}: {
  suite: SuiteRow;
  row?: AccountRow | undefined;
  ticked: ReadonlySet<string>;
  onChange: (ticked: ReadonlySet<string>) => void;
}) => (
  <FieldSet>
    <FieldLegend variant="label">Services for this account</FieldLegend>
    <ul className="flex flex-col divide-y">
      {(suite.choices ?? []).map((service) => {
        const fixed = row?.choice?.on.includes(service.id) === true;
        return (
          <ServiceLine
            checked={fixed || ticked.has(service.id)}
            fixed={fixed}
            key={service.id}
            onChange={(checked) => {
              const next = new Set(ticked);
              if (checked) {
                next.add(service.id);
              } else {
                next.delete(service.id);
              }
              onChange(next);
            }}
            service={service}
            suite={suite}
          />
        );
      })}
    </ul>
  </FieldSet>
);

/** What the checklist was opened for. */
export interface Choosing {
  /** What else the sign-in says: its account and app. */
  readonly base: Omit<SignInInput, "service" | "services" | "left_out">;
  /** The account whose services are chosen; none for a new one. */
  readonly row?: AccountRow | undefined;
  /** Another account of a suite that has one: the sheet asks for its name. */
  readonly naming?: true;
  /** What starts ticked, after a sign-in that came to nothing. */
  readonly ticked?: ReadonlySet<string> | undefined;
}

const words = (suite: SuiteRow, { naming, row }: Choosing) => {
  if (row !== undefined) {
    return {
      description: `Everything newly ticked is added in one sign-in at ${suite.name}. What you leave unticked stays off.`,
      title: `Services of ${accountTitle(row).title}`,
    };
  }
  return {
    description: `Everything ticked is asked for in one sign-in at ${suite.name}. Untick what you don't want for this account. You can add it later.`,
    title:
      naming === true
        ? `Add another ${suite.name} account`
        : `Connect ${suite.name}`,
  };
};

/** What the person's press amounts to: a sign-in, a choice to keep, or something to put right. */
const pressed = (
  suite: SuiteRow,
  { naming, row }: Choosing,
  account: string,
  action: Action | undefined
) => {
  const name = naming === true ? whyNotName(suite, account) : null;
  if (name !== null) {
    return { problem: name } as const;
  }
  if (action !== undefined) {
    return { action } as const;
  }
  return row === undefined
    ? ({ problem: "Tick at least one service." } as const)
    : ({ keep: row } as const);
};

const ChooseServices = ({
  suite,
  choosing,
  prepare,
  onStart,
  manage,
  onClose,
}: {
  suite: SuiteRow;
  choosing: Choosing;
  /** The sign-in with the app picked on the row, as onStart will send it. */
  prepare: (action: Action) => Action;
  onStart: Start;
  manage: Manage;
  onClose: () => void;
}) => {
  const { base, naming, row } = choosing;
  const [ticked, setTicked] = useState(
    () => choosing.ticked ?? startsTicked(suite, row)
  );
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string>();
  const field = useId();
  const account = tidyName(name);
  const chosen = chosenInput(
    suite,
    ticked,
    naming === true ? { ...base, account } : base,
    row
  );
  const input =
    chosen === undefined
      ? undefined
      : prepare({ input: chosen, kind: "sign-in" }).input;
  // Nothing to ask connect about until there is a name it would take.
  const nameable = naming !== true || whyNotName(suite, account) === null;
  const review = useReview(nameable ? input : undefined);
  const action = input === undefined ? undefined : seen(input, review);
  return (
    <FormSheet
      {...words(suite, choosing)}
      footer={
        <>
          {/* Beside the button: the list is longer than the sheet, so above it nobody would see why. */}
          {problem !== undefined && (
            <FieldError id={`${field}-problem`}>{problem}</FieldError>
          )}
          {action === undefined ? (
            <Button type="submit">
              {row === undefined ? "Continue" : "Save"}
            </Button>
          ) : (
            <ContinueButtons
              action={action}
              label={`Continue to ${suite.name}`}
              suite={suite}
            />
          )}
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
        </>
      }
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const next = pressed(suite, choosing, account, action);
        setProblem(next.problem);
        if (next.problem !== undefined) {
          return;
        }
        onClose();
        if (next.action === undefined) {
          // Nothing new to ask the provider for: only what is left out changed.
          manage.leaveOut(
            suite,
            next.keep,
            leftOutOf(suite, ticked, next.keep)
          );
          return;
        }
        // Inside the submit, so the browser lets the sign-in's tab open.
        onStart(
          suite,
          next.action,
          sentPrivately(event.nativeEvent) ? "private" : "here"
        );
      }}
      open
    >
      <div className="flex flex-col gap-5">
        {naming === true && (
          <Field>
            <FieldLabel htmlFor={field}>
              Name for the new {suite.name} account
            </FieldLabel>
            <Input
              autoComplete="off"
              aria-describedby={`${field}-problem`}
              id={field}
              onChange={(event) => {
                setProblem(undefined);
                setName(event.currentTarget.value);
              }}
              placeholder="work"
              value={name}
            />
          </Field>
        )}
        <ReviewLines review={review} suite={suite} />
        <ServiceChecklist
          onChange={(next) => {
            setProblem(undefined);
            setTicked(next);
          }}
          row={row}
          suite={suite}
          ticked={ticked}
        />
      </div>
    </FormSheet>
  );
};

/**
 * Beside a sign-in that asked for several services and has not finished, or failed. A provider
 * that refuses such a request may say so on its own page and send nobody back, so the row names
 * the likely reason and goes on without it in one press; with none to name, the person chooses.
 */
const RefusalOffer = ({
  suite,
  asked,
  prepare,
  onStart,
  onChoose,
}: {
  suite: SuiteRow;
  asked: SignInInput;
  prepare: (action: Action) => Action;
  onStart: Start;
  onChoose: (choosing: Choosing) => void;
}) => {
  const likely = likelyRefused(suite, asked);
  const names = namesIn(likely.map(({ name }) => name));
  const rest = likely.length === 0 ? undefined : without(asked, likely);
  const input =
    rest === undefined
      ? undefined
      : prepare({ input: rest, kind: "sign-in" }).input;
  // Asked for before the press, so the press itself opens the provider.
  const review = useReview(input);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className={`${QUIET} min-w-0 flex-1 basis-48`}>
        {input === undefined
          ? `If ${suite.name} refused the sign-in, choose fewer services.`
          : `If ${suite.name} refused the sign-in, the likely reason is ${names}: not every account can use ${likely.length === 1 ? "it" : "them"}.`}
      </p>
      {input === undefined ? (
        <Button
          onClick={() => {
            const { account } = asked;
            const row = suite.accounts.find((each) => each.account === account);
            onChoose({
              base: account === undefined ? {} : { account },
              row,
              ticked: ticksAgain(asked, account, row),
            });
          }}
          size="sm"
          variant="outline"
        >
          Choose fewer services
        </Button>
      ) : (
        <Button
          onClick={() => {
            onStart(suite, seen(input, review));
          }}
          size="sm"
          variant="outline"
        >
          Go on without {names}
        </Button>
      )}
      <ReviewLines review={review} suite={suite} />
    </div>
  );
};

/** The checklist while it is open: mounted afresh each time, so it starts from the row as it is. */
export const OpenChecklist = ({
  choosing,
  ...props
}: Omit<ComponentProps<typeof ChooseServices>, "choosing"> & {
  choosing: Choosing | undefined;
}) =>
  choosing === undefined ? null : (
    <ChooseServices {...props} choosing={choosing} />
  );

export const AfterRefusal = ({
  asked,
  ...props
}: Omit<ComponentProps<typeof RefusalOffer>, "asked"> & {
  /** The sign-in to offer again; nothing while none waits and none failed. */
  asked: SignInInput | undefined;
}) => (asked === undefined ? null : <RefusalOffer {...props} asked={asked} />);
