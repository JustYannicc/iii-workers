// The buttons at the end of the dialog: what each step can go on with, and the way out of it.
import { Button } from "console-blocks/ui/button";

import type { Flow, Happened, Step } from "./flow.ts";
import { useLate } from "./late.ts";
import { OwnBrowserButton } from "./own-browser-button.tsx";
import { PageButton } from "./page-button.tsx";
import type { Service } from "./service.ts";
import { FIX_WORDS } from "./status.ts";
import type { PageFix } from "./status.ts";

/** The way on from a sign-in that stopped, where it is not the form it started from. */
export interface Retry {
  readonly onPress: () => void;
  readonly words: string;
}

/** The sign-in's page once more, or another code: nothing where it has neither. */
const Again = ({
  code,
  onPress,
  service,
}: {
  /** Whether a code is shown already. */
  readonly code: boolean;
  readonly onPress: (() => void) | undefined;
  readonly service: Service;
}) =>
  onPress === undefined || (service.kind === "code" && !code) ? null : (
    <Button onClick={onPress} variant="outline">
      {service.kind === "code" ? "Get a new code" : "Try again"}
    </Button>
  );

/** The way on from a check that takes long. A key is not kept here: its form asks for it again. */
const AfterAWhile = ({
  onPress,
  onStartOver,
  service,
}: {
  readonly onPress: (() => void) | undefined;
  readonly onStartOver: () => void;
  readonly service: Service;
}) =>
  useLate() ? (
    <Button
      onClick={service.kind === "key" ? onStartOver : (onPress ?? onStartOver)}
      variant="outline"
    >
      Try again
    </Button>
  ) : null;

const AfterDone = ({
  onClose,
  onPage,
  step: { called, page },
}: {
  readonly onClose: () => void;
  readonly onPage: ((page: PageFix) => void) | undefined;
  readonly step: Extract<Step, { readonly at: "done" }>;
}) => (
  <>
    <Button
      onClick={onClose}
      variant={page === undefined ? "default" : "ghost"}
    >
      Done
    </Button>
    {page !== undefined && (
      <PageButton
        called={called}
        onOpen={() => {
          onPage?.(page);
        }}
        url={page.url}
      >
        {FIX_WORDS[page.does]}
      </PageButton>
    )}
  </>
);

/** Sends what was pasted or chosen, once: not while the site is being asked. */
const GiveIt = ({
  formId,
  step,
}: {
  readonly formId: string;
  readonly step: Extract<Step, { readonly at: "bring" }>;
}) => (
  <Button disabled={step.trying !== undefined} form={formId} type="submit">
    Use this sign-in
  </Button>
);

export const Footer = ({
  asksApp,
  editing,
  flow,
  formId,
  none,
  onBring,
  onClose,
  onHappen,
  onOpenAgain,
  onPage,
  replaces,
  retry,
  saving,
  service,
  signsInNext,
}: {
  /** Whether an app has to be added before the sign-in can start. */
  readonly asksApp: boolean;
  readonly editing: boolean;
  readonly flow: Flow;
  readonly formId: string;
  /** Whether the service has no app to go back to. */
  readonly none: boolean;
  /** After one that failed: hands over the sign-in of the person's own browser, where it is taken. */
  readonly onBring: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onHappen: (happened: Happened) => void;
  readonly onOpenAgain: (() => void) | undefined;
  /** The person opened the page that changes what keeps the account from being used. */
  readonly onPage: ((page: PageFix) => void) | undefined;
  readonly replaces: boolean;
  readonly retry: Retry | undefined;
  readonly saving: boolean;
  readonly service: Service;
  readonly signsInNext: boolean;
}) => {
  const cancel = (
    <Button onClick={onClose} variant="ghost">
      Cancel
    </Button>
  );
  const goBack = () => {
    onHappen({ type: "back" });
  };
  switch (flow.step.at) {
    case "app": {
      const next = signsInNext ? "Save and sign in" : "Save and continue";
      return (
        <>
          {none ? (
            cancel
          ) : (
            <Button onClick={goBack} variant="ghost">
              Back
            </Button>
          )}
          <Button disabled={saving} form={formId} type="submit">
            {editing ? "Save" : next}
          </Button>
        </>
      );
    }
    case "ask": {
      if (service.cannotStart !== undefined) {
        return cancel;
      }
      const words = service.kind === "key" ? "Connect" : "Sign in";
      const start = replaces ? "Replace it" : words;
      return (
        <>
          {cancel}
          <Button disabled={saving} form={formId} type="submit">
            {asksApp ? "Continue" : start}
          </Button>
        </>
      );
    }
    case "bring": {
      return (
        <>
          {cancel}
          <GiveIt formId={formId} step={flow.step} />
        </>
      );
    }
    // Its answers stand beside the question; closing is a no.
    case "whose": {
      return cancel;
    }
    case "checking": {
      return (
        <>
          {cancel}
          <AfterAWhile
            onPress={onOpenAgain}
            onStartOver={goBack}
            service={service}
          />
        </>
      );
    }
    case "done": {
      return <AfterDone onClose={onClose} onPage={onPage} step={flow.step} />;
    }
    case "failed": {
      return (
        <>
          {cancel}
          <OwnBrowserButton onPress={onBring} />
          <Button onClick={retry?.onPress ?? goBack}>
            {retry?.words ?? "Try again"}
          </Button>
        </>
      );
    }
    case "waiting": {
      return (
        <>
          {cancel}
          <Again
            code={flow.step.code !== undefined}
            onPress={onOpenAgain}
            service={service}
          />
        </>
      );
    }
    default: {
      return flow.step satisfies never;
    }
  }
};
