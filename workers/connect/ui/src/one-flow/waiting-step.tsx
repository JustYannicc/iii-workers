// What is said while the person signs in elsewhere: in a tab, or on the page that approves a code.
import { CopyButton } from "console-blocks/copy-button";
import { Button } from "console-blocks/ui/button";
import { ExternalLinkIcon, Loader2Icon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { Opener } from "../sign-in-tab.ts";
import { CheckTheApp } from "./app-form.tsx";
import { useLate } from "./late.ts";
import type { Code, Service } from "./service.ts";

export const Busy = ({ children }: { readonly children: ReactNode }) => (
  <output className="flex items-center gap-2.5 py-2">
    <Loader2Icon
      aria-hidden
      className="text-muted-foreground size-4 shrink-0 animate-spin motion-reduce:animate-none"
    />
    {children}
  </output>
);

/** What to do about a sign-in nobody came back from for a while. */
const StillWaiting = ({
  children,
  first,
}: {
  readonly children: ReactNode;
  /** Said until then. */
  readonly first?: string;
}) => {
  const said = useLate() ? children : first;
  return said === undefined ? null : (
    <p className="text-muted-foreground text-pretty">{said}</p>
  );
};

/** For a sign-in nobody came back from for a while: its page may have refused for the app's sake. */
const LateAtTheApp = ({ service }: { readonly service: Service }) =>
  useLate() ? <CheckTheApp service={service} /> : null;

/** While what was given is tried at the service. */
export const Checking = () => (
  <>
    <Busy>Checking that it works.</Busy>
    {useLate() && (
      <p className="text-muted-foreground">This is taking longer than usual.</p>
    )}
  </>
);

/** What the sign-in gives iii, in the dialog's own text colour: it is read before the approval. */
export const Rights = ({
  service: { rights },
}: {
  readonly service: Service;
}) => (rights === undefined ? null : <p className="text-pretty">{rights}</p>);

/** What the person does with the code on the page that approves it. */
const USE: Readonly<Record<Code["use"], string>> = {
  check: "check that it shows this code and approve the sign-in.",
  enter: "sign in there and enter this code.",
  if_asked:
    "sign in there and allow this connection. If it asks for a code, it is:",
};

const CodeToApprove = ({
  approver,
  code: { code, link, use },
  openTab,
}: {
  readonly approver: string;
  readonly code: Code;
  readonly openTab: (() => Opener) | undefined;
}) => {
  const opens = `Open ${approver}'s page`;
  return (
    <>
      <p className="text-pretty">
        {opens}, {USE[use]}
      </p>
      <div className="bg-muted flex w-full items-center justify-between gap-2 rounded-lg py-2 pr-2 pl-3">
        <code className="min-w-0 font-mono text-lg tracking-widest break-all select-all">
          {code}
        </code>
        <CopyButton label="Copy the code" value={code} />
      </div>
      <Button
        className="max-w-full"
        nativeButton={false}
        render={
          <a
            aria-label={opens}
            href={link}
            onClick={(event) => {
              // Opened by this page, so a tab the provider sends back can close itself.
              const tab = openTab?.().open("", "_blank") ?? null;
              // The browser refused: the link opens as any other.
              if (tab === null) {
                return;
              }
              event.preventDefault();
              tab.opener = null;
              tab.location.replace(link);
            }}
            rel="noopener noreferrer"
            target="_blank"
          />
        }
      >
        <span className="truncate">{opens}</span>
        <ExternalLinkIcon aria-hidden data-icon="inline-end" />
      </Button>
    </>
  );
};

export const WaitingStep = ({
  cameBack = false,
  children,
  code,
  openTab,
  ownApp = false,
  service,
}: {
  /** Whether the person is back from the provider already. */
  readonly cameBack?: boolean;
  /** What it shows instead, where there is more to it than a tab. */
  readonly children?: ReactElement | undefined;
  readonly code: Code | undefined;
  /** For the page that approves a code; its link opens as any other without it. */
  readonly openTab?: (() => Opener) | undefined;
  /** Whether it goes through an app somebody registered, not one the service makes by itself. */
  readonly ownApp?: boolean;
  readonly service: Service;
}) => {
  const approver = service.approver ?? service.name;
  if (children !== undefined) {
    return children;
  }
  if (code !== undefined) {
    return (
      <>
        <Rights service={service} />
        <CodeToApprove approver={approver} code={code} openTab={openTab} />
        <StillWaiting>
          Still waiting for {approver}. If you approved it and nothing happens,
          get a new code.
        </StillWaiting>
      </>
    );
  }
  if (service.kind === "code") {
    return (
      <Busy>
        {cameBack
          ? `Waiting for ${approver} to confirm the sign-in.`
          : `Getting a code from ${approver}.`}
      </Busy>
    );
  }
  if (service.kind === "website") {
    return <Busy>Sign in at {service.name} in the tab that opened.</Busy>;
  }
  return cameBack ? (
    <Checking />
  ) : (
    <>
      <Rights service={service} />
      <Busy>Sign in at {service.name} in the tab that opened.</Busy>
      <StillWaiting first="This closes by itself once you are signed in.">
        {`Still waiting for ${approver}. If its page doesn't come back, try again.`}
      </StillWaiting>
      {ownApp && <LateAtTheApp service={service} />}
    </>
  );
};
