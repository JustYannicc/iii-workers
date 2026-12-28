// The one dialog an account is connected in, for every service and for its first account as for its
// tenth. What it asks follows from the service's kind and from what its description says.
import { Dialog } from "console-blocks/dialog";
import { usePrivateQuestion } from "iii-effect-ui/react";
import { CircleCheckIcon } from "lucide-react";
import { useId, useState } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import { inQuestion } from "../called.ts";
import type { Called } from "../called.ts";
import { useHoldsRow } from "../holds-row.tsx";
import type { Opener } from "../sign-in-tab.ts";
import { AppForm, Said } from "./app-form.tsx";
import { Ask } from "./ask.tsx";
import { AccountDetails, Covered } from "./covered.tsx";
import { Footer } from "./dialog-footer.tsx";
import type { Retry } from "./dialog-footer.tsx";
import { appNow, isOwnApp } from "./flow.ts";
import type { Flow, Happened, Step } from "./flow.ts";
import { OwnSteps } from "./own-browser.tsx";
import { signsInWithApp } from "./service.ts";
import type { App, AppGiven, Given, Service } from "./service.ts";
import type { PageFix } from "./status.ts";
import type { Brought } from "./use-own-browser.ts";
import { Busy, Checking, WaitingStep } from "./waiting-step.tsx";
import { WayChoice } from "./way-choice.tsx";

const Done = ({
  service,
  step,
}: {
  readonly service: Service;
  readonly step: Extract<Step, { readonly at: "done" }>;
}) => (
  <>
    <p className="flex items-center gap-2.5 py-2">
      <CircleCheckIcon
        aria-hidden
        className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
      />
      {step.account ?? `iii keeps it for ${service.name}.`}
      {step.called !== undefined && <AccountDetails called={step.called} />}
    </p>
    {step.said !== undefined && (
      <p className="text-pretty">
        <Covered called={step.called} text={step.said} />
      </p>
    )}
    {step.off !== undefined && (
      <p className="text-muted-foreground text-pretty">{step.off}</p>
    )}
  </>
);

/** What a new account is for, where the rest of the service works without one. */
const OnlyFor = ({ service: { onlyFor } }: { readonly service: Service }) =>
  onlyFor === undefined ? null : (
    <p className="text-pretty">
      {`This is only for ${onlyFor}. The rest works without an account.`}
    </p>
  );

/** Why nobody can sign in right now, and the one thing to press where something fixes it. */
const CannotStart = ({
  action,
  why,
}: {
  readonly action: ReactNode;
  readonly why: NonNullable<Service["cannotStart"]>;
}) =>
  why.checking === true ? (
    <Busy>{why.said}</Busy>
  ) : (
    <div className="flex flex-col items-start gap-3">
      <p className="text-pretty" role="alert">
        {why.said}
      </p>
      {action}
    </div>
  );

/**
 * What is asked before a sign-in starts, or why none can start. A form that is open stays when a
 * later check finds that none can, as it was and with what was typed: the reason stands above it.
 */
const AskStep = ({
  blockedAction,
  service,
  ...ask
}: Omit<ComponentProps<typeof Ask>, "blocked"> & {
  readonly blockedAction: ReactNode;
}) => {
  const why = service.cannotStart;
  const [last, setLast] = useState(why === undefined ? service : undefined);
  if (why === undefined && last !== service) {
    setLast(service);
  }
  const asked = why === undefined ? service : last;
  return (
    <>
      {why !== undefined && <CannotStart action={blockedAction} why={why} />}
      {asked !== undefined && (
        <Ask {...ask} blocked={why !== undefined} service={asked} />
      )}
    </>
  );
};

const titleOf = (
  step: Step,
  service: Service,
  account: string | undefined,
  editing: App | undefined
): string => {
  switch (step.at) {
    case "app": {
      return editing === undefined ? "Add OAuth app" : `Edit ${editing.name}`;
    }
    case "ask":
    case "waiting": {
      return account ?? `Add ${service.name} account`;
    }
    case "bring": {
      return "Use the sign-in from your own browser";
    }
    case "whose": {
      return "Is this your account?";
    }
    case "checking": {
      return `Connecting ${service.name}`;
    }
    case "done": {
      if (step.account !== undefined) {
        return "Connected";
      }
      return service.kind === "key" ? "Key saved" : "Sign-in saved";
    }
    case "failed": {
      return "That didn't work";
    }
    default: {
      return step satisfies never;
    }
  }
};

const noAppYet = ({ appPerAccount, name }: Service): string =>
  `There is no OAuth app for ${name} yet. ${
    appPerAccount === true
      ? "Each account needs one of its own."
      : "You make one once, for all its accounts."
  }`;

/** Why the form of a new app opened by itself: there is none, or none that is free. */
const whyAnApp = (service: Service, isFirst: boolean): string | undefined => {
  if (isFirst) {
    return noAppYet(service);
  }
  return service.appPerAccount === true
    ? `Each ${service.name} account needs an OAuth app of its own.`
    : undefined;
};

/**
 * How the dialog names the account that signs in again: readable in its title, with its details
 * covered below. Before a key kept here is replaced it asks, so its title says them openly.
 */
const useNamed = (
  account: Called | undefined,
  { at }: Step,
  replaces: boolean
) => {
  const { live, wasRead } = usePrivateQuestion();
  if (account === undefined || (at !== "ask" && at !== "waiting")) {
    return {};
  }
  if (replaces && at === "ask") {
    return { isMeant: wasRead, title: inQuestion(account, live) };
  }
  return account.details.length === 0
    ? { title: account.tag }
    : { details: <AccountDetails called={account} />, title: account.tag };
};

export const AccountDialog = ({
  about,
  account,
  addressAbove,
  apps,
  attempt,
  before,
  blockedAction,
  brought,
  flow,
  logo,
  onBring,
  onClose,
  onConnect,
  onHappen,
  onOpenAgain,
  onPage,
  onSaveApp,
  onWay,
  openTab,
  replaces = false,
  retry,
  saving = false,
  service,
  shows,
  signsInNext = false,
}: {
  /** Beside what is asked, or beside the sign-in that waits. */
  readonly about?: ReactNode;
  /** The account that signs in again; none for a new one. */
  readonly account?: Called | undefined;
  /** Whether what stands beside what is asked says the address the app has to allow. */
  readonly addressAbove?: boolean;
  readonly apps: readonly App[];
  /** Which try it is, so that another one waits anew. */
  readonly attempt?: string | undefined;
  /** What was asked and given before, kept for another try. */
  readonly before?: Given["asked"] | undefined;
  /** What to press when nobody can sign in right now. */
  readonly blockedAction?: ReactNode;
  /** The calls of a sign-in from the person's own browser; none where it cannot be brought. */
  readonly brought?: Brought | undefined;
  readonly flow: Flow;
  readonly logo: ReactNode;
  /** Hands over the sign-in of the person's own browser once one failed here; none where the row offers it. */
  readonly onBring?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onConnect: (given: Given) => void;
  readonly onHappen: (happened: Happened) => void;
  /** Opens the sign-in's tab again, for one that was closed; none where it has no tab. */
  readonly onOpenAgain?: (() => void) | undefined;
  /** The person opened the page that changes what keeps a saved account from being used. */
  readonly onPage?: (page: PageFix) => void;
  /** None where the service takes no app of the person's: its form is never shown then. */
  readonly onSaveApp?: (given: AppGiven, editing: string | undefined) => void;
  /** The person picked another of the service's ways in; none where it has one. */
  readonly onWay?: (way: string) => void;
  /** Opens a tab in the click, for the page that approves a code; none where no code is shown. */
  readonly openTab?: () => Opener;
  /** Whether it takes the place of a key somebody else keeps here: its button says so. */
  readonly replaces?: boolean;
  readonly retry?: Retry | undefined;
  /** Whether what was given is still on its way: its form is inert until connect answered. */
  readonly saving?: boolean;
  readonly service: Service;
  /** What the waiting step shows, where there is more to it than a tab. */
  readonly shows?: ReactElement | undefined;
  /** Whether saving the app starts the sign-in at once. */
  readonly signsInNext?: boolean;
}) => {
  useHoldsRow(true);
  const formId = useId();
  const { step } = flow;
  const editing =
    step.at === "app"
      ? apps.find((app) => app.ref === step.editing)
      : undefined;
  const none =
    apps.every(({ outdated }) => outdated === true) &&
    service.automatic !== true;
  const named = useNamed(account, step, replaces);
  const whyApp =
    step.at === "app" && editing === undefined
      ? whyAnApp(service, none)
      : undefined;
  // Before anything of one way in was given; its first app's form is where some of them start.
  const chooses = step.at === "ask" || (step.at === "app" && none);
  return (
    <Dialog
      description={named.details ?? whyApp}
      footer={
        <Footer
          asksApp={
            signsInWithApp(service) && appNow(service, apps, flow) === undefined
          }
          editing={editing !== undefined}
          flow={flow}
          formId={formId}
          none={none}
          onBring={onBring}
          onClose={onClose}
          onHappen={onHappen}
          onOpenAgain={onOpenAgain}
          onPage={onPage}
          replaces={replaces}
          retry={retry}
          saving={saving}
          service={service}
          signsInNext={signsInNext}
        />
      }
      logo={logo}
      onClose={onClose}
      open
      title={titleOf(step, service, named.title, editing)}
    >
      {chooses && (
        <>
          <WayChoice onChange={onWay} service={service} />
          <OnlyFor service={service} />
        </>
      )}
      {step.at === "ask" && (
        <AskStep
          about={about}
          addressAbove={addressAbove}
          apps={apps}
          before={before}
          blockedAction={blockedAction}
          flow={flow}
          formId={formId}
          key={service.id}
          isMeant={named.isMeant}
          onConnect={onConnect}
          onHappen={onHappen}
          service={service}
        />
      )}
      {step.at === "app" && (
        <>
          <AppForm
            editing={editing}
            formId={formId}
            key={step.editing ?? "new"}
            onSave={(given) => {
              onSaveApp?.(given, step.editing);
            }}
            others={apps.length > 1}
            service={service}
            site={flow.site}
          />
          <Said said={step.said} />
        </>
      )}
      {step.at === "waiting" && (
        <>
          <WaitingStep
            code={step.code}
            key={attempt}
            openTab={openTab}
            ownApp={isOwnApp(service, appNow(service, apps, flow))}
            service={service}
          >
            {shows}
          </WaitingStep>
          {about}
        </>
      )}
      <OwnSteps
        brought={brought}
        formId={formId}
        service={service}
        step={step}
      />
      {step.at === "checking" && <Checking />}
      {step.at === "failed" && <Said said={step.said} />}
      {step.at === "done" && <Done service={service} step={step} />}
    </Dialog>
  );
};
