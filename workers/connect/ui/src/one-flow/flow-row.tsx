// A service's row with the dialog that adds an account or signs one in again, whatever the service
// is and wherever its sign-in runs. What a press does, and which step the dialog is on, is the
// wiring's: suite-flow.tsx, mcp-flow.tsx, manual-flow.tsx and step-flow.tsx.
import { Button } from "console-blocks/ui/button";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import { AccountDialog } from "./account-dialog.tsx";
import type { Flow } from "./flow.ts";
import { ServiceRow } from "./service-row.tsx";
import { calledOf } from "./service.ts";
import type { App, Service } from "./service.ts";
import { WaitingStep } from "./waiting-step.tsx";

/** A sign-in that waits with no dialog over the page, said on the row beside it. */
export const WaitingBeside = ({
  children,
  onCancel,
  onContinue,
  service,
  shows,
}: {
  /** Under it, such as what to know of the sign-in. */
  readonly children?: ReactNode;
  readonly onCancel: () => void;
  readonly onContinue?: (() => void) | undefined;
  readonly service: Service;
  /** What it shows, where there is more to it than a tab. */
  readonly shows?: ReactElement | undefined;
}) => (
  <div className="flex flex-col items-start gap-2 rounded-xl border p-3">
    <WaitingStep code={undefined} service={service}>
      {shows}
    </WaitingStep>
    <div className="flex gap-2">
      {onContinue !== undefined && (
        <Button onClick={onContinue} size="sm">
          I am signed in
        </Button>
      )}
      <Button onClick={onCancel} size="sm" variant="ghost">
        Cancel
      </Button>
    </div>
    {children}
  </div>
);

/** What the dialog asks of its wiring, beside what the row knows. */
type DialogProps = Omit<
  ComponentProps<typeof AccountDialog>,
  "account" | "apps" | "flow" | "logo" | "service"
>;

const NO_APPS: readonly App[] = [];

export const FlowRow = ({
  apps = NO_APPS,
  children,
  dialog,
  flow,
  own,
  ...row
}: ComponentProps<typeof ServiceRow> & {
  readonly apps?: readonly App[];
  readonly children?: ReactNode;
  readonly dialog: DialogProps;
  /** The dialog's step; none while it is closed, or waits beside the page. */
  readonly flow: Flow | undefined;
  /** The account that signs in again; none for a new one. */
  readonly own: string | undefined;
}) => {
  const again = row.accounts.find(({ id }) => id === own);
  return (
    <>
      <ServiceRow {...row}>{children}</ServiceRow>
      {flow !== undefined && (
        <AccountDialog
          {...dialog}
          account={again && calledOf(again)}
          apps={apps}
          flow={flow}
          logo={row.logo}
          service={row.service}
        />
      )}
    </>
  );
};
