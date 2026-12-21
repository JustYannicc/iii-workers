import type { Host, SecretKeyFieldProps } from "@iii-dev/console-ui";
import type * as Ui from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import type { ComponentType, ReactNode } from "react";

import { AgentsPage } from "./agents-page.tsx";
import type { OpenTab } from "./mcp-accounts-view.tsx";
import { AccountsPage } from "./page.tsx";

export type ConsoleUi = Pick<
  typeof Ui,
  "LiveRegion" | "PageHeader" | "PageMain" | "PageShell"
> & {
  readonly openTab: OpenTab;
  readonly Confirmation: ComponentType<{ children: ReactNode }>;
};

export const registerPages = (
  host: Pick<Host, "iii" | "pages" | "panels" | "components">,
  ui: ConsoleUi
) => {
  // The console's own secrets field: it keeps a pasted secret in iii's secrets worker and hands the
  // page its secret://NAME. Consoles before it do not have it, and the page asks for the name.
  const secretField: ComponentType<SecretKeyFieldProps> | undefined =
    host.components.SecretKeyField;
  host.pages.register({
    configurationId: "connect",
    // Page ids are one namespace across every worker's pages: gateway's Models page is "accounts".
    id: "connect-accounts",
    render: (props) => (
      <ConsolePage host={host}>
        <ui.Confirmation>
          <AccountsPage
            ui={ui}
            {...props}
            panels={host.panels}
            secretField={secretField}
          />
        </ui.Confirmation>
      </ConsolePage>
    ),
    title: "Connections",
  });
  host.pages.register({
    id: "connect-coding-agents",
    render: (props) => (
      <ConsolePage host={host}>
        <ui.Confirmation>
          <AgentsPage ui={ui} {...props} />
        </ui.Confirmation>
      </ConsolePage>
    ),
    title: "Coding agents",
  });
};
