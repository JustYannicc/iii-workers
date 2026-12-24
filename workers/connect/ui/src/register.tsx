import type { Host } from "@iii-dev/console-ui";
import type * as Ui from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import type { ComponentType, ReactNode } from "react";

import {
  accountChanged,
  clientsChanged,
  inputChanged,
  keeperSettingsChanged,
  labelAccount,
  leaveOutServices,
  registerService,
  removeClient,
  removeService,
  renameAccount,
  setClient,
  setDefaultAccount,
  stepsForget,
  stepsRename,
  stepsWorkersChanged,
} from "../../src/contracts.ts";
import { AgentsPage } from "./agents-page.tsx";
import { CONNECTIONS_PAGE, openWhenBack } from "./come-back.ts";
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

/**
 * Heard while Connections is closed too: what another tab, an agent or a worker changed, added or
 * took away does not come back from the last visit as it was. The functions beside the events are
 * those that raise none.
 */
const CHANGED_ELSEWHERE = [
  accountChanged,
  clientsChanged,
  inputChanged,
  keeperSettingsChanged,
  labelAccount,
  leaveOutServices,
  registerService,
  removeClient,
  removeService,
  renameAccount,
  setClient,
  setDefaultAccount,
  stepsForget,
  stepsRename,
  stepsWorkersChanged,
].map(({ id }) => id);

export const registerPages = (
  host: Pick<Host, "iii" | "pages" | "panels">,
  ui: ConsoleUi
) => {
  host.pages.register({
    configurationId: "connect",
    // Page ids are one namespace across every worker's pages: gateway's Models page is "accounts".
    id: CONNECTIONS_PAGE,
    render: (props) => (
      <ConsolePage host={host} outdateOn={CHANGED_ELSEWHERE}>
        <ui.Confirmation>
          <AccountsPage ui={ui} {...props} panels={host.panels} />
        </ui.Confirmation>
      </ConsolePage>
    ),
    title: "Connections",
  });
  host.pages.register({
    id: "connect-coding-agents",
    render: (props) => (
      <ConsolePage host={host} remember={false}>
        <ui.Confirmation>
          <AgentsPage ui={ui} {...props} />
        </ui.Confirmation>
      </ConsolePage>
    ),
    title: "Coding agents",
  });
  openWhenBack(window, host.panels);
};
