// The buttons at the end of the dialog: what each step can go on with, and the way out of it.
import { Button } from "console-blocks/ui/button";

import type { Flow, Happened } from "./flow.ts";
import { useLate } from "./late.ts";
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

export const Footer = ({
  asksApp,
  editing,
  flow,
  formId,
  none,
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
      const { page } = flow.step;
      return (
        <>
          <Button
            onClick={onClose}
            variant={page === undefined ? "default" : "ghost"}
          >
            Done
          </Button>
          {page !== undefined && (
            <Button
              nativeButton={false}
              render={
                <a
                  href={page.url}
                  onClick={() => {
                    onPage?.(page);
                  }}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {FIX_WORDS[page.does]}
                </a>
              }
            />
          )}
        </>
      );
    }
    case "failed": {
      return (
        <>
          {cancel}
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
