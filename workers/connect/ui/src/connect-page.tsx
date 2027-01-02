import type { Host, PageRenderProps } from "@iii-dev/console-ui";
import type * as Ui from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import type { ComponentType, ReactNode } from "react";

import {
  accountChanged,
  chooseAgentsWay,
  agentsWaySeen,
  clientsChanged,
  inputChanged,
  keeperSettingsChanged,
  labelAccount,
  leaveOutServices,
  serviceRegistration,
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
import { AccountsPage } from "./page.tsx";
import type { OpenTab } from "./sign-in-tab.ts";
import { signInsUnderWay } from "./state.ts";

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

/**
 * Heard while Connections is closed too: what another tab, an agent or a worker changed, added or
 * took away does not come back from the last visit as it was. The functions beside the events are
 * those that raise none.
 */
const CHANGED_ELSEWHERE = [
  accountChanged,
  chooseAgentsWay,
  agentsWaySeen,
  clientsChanged,
  inputChanged,
  keeperSettingsChanged,
  labelAccount,
  leaveOutServices,
  serviceRegistration,
  removeClient,
  removeService,
  renameAccount,
  setClient,
  setDefaultAccount,
  stepsForget,
  stepsRename,
  stepsWorkersChanged,
].map(({ id }) => id);

/**
 * What the tab keeps of each page for the next visit: of the coding agents' nothing. Connections can
 * be open in two panes at once, and a sign-in begun in one is never begun again in the other, nor
 * when the page is opened again before it ended.
 */
const KEEPS = {
  agents: { remember: false },
  connections: {
    outdateOn: CHANGED_ELSEWHERE,
    together: { staysWhile: signInsUnderWay },
  },
} as const;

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
  <ConsolePage host={host} {...KEEPS[which]}>
    <ui.Confirmation>
      {which === "agents" ? (
        <AgentsPage ui={ui} {...props} />
      ) : (
        <AccountsPage ui={ui} {...props} panels={host.panels} />
      )}
    </ui.Confirmation>
  </ConsolePage>
);
