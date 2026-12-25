import type { Host, PageRenderProps } from "@iii-dev/console-ui";
import type * as Ui from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import type { ComponentType, ReactNode } from "react";

import { AgentsPage } from "./agents-page.tsx";
import { AccountsPage } from "./page.tsx";
import type { OpenTab } from "./sign-in-tab.ts";

export type ConsoleUi = Pick<
  typeof Ui,
  "LiveRegion" | "PageHeader" | "PageMain" | "PageShell"
> & {
  readonly openTab: OpenTab;
  /** This console's own address, where a sign-in's tab goes back to. It opens nothing. */
  readonly consoleAddress: () => string;
  readonly Confirmation: ComponentType<{ children: ReactNode }>;
};

/** Which of connect's two pages it is: both are in one file, since they share most of their code. */
export interface WhichPage {
  readonly which: "agents" | "connections";
}

export const ConnectPage = ({
  host,
  ui,
  which,
  ...props
}: PageRenderProps &
  WhichPage & {
    readonly host: Pick<Host, "iii" | "panels">;
    readonly ui: ConsoleUi;
  }) => (
  <ConsolePage host={host} remember={false}>
    <ui.Confirmation>
      {which === "agents" ? (
        <AgentsPage ui={ui} {...props} />
      ) : (
        <AccountsPage ui={ui} {...props} panels={host.panels} />
      )}
    </ui.Confirmation>
  </ConsolePage>
);
