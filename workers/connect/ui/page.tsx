// Connect's page in iii's console, built by build.mjs into dist/page.js and served by
// src/console-ui.ts as the script asset connect/page.js (dist/styles.css is connect/styles.css).
// Every registration goes through `host`, so a hot reload or a disconnect takes it away again.
// ConsolePage gives the page's atoms (src/state.ts) the tab's engine client.
import type { Host, SecretKeyFieldProps } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import type { ComponentType } from "react";

import { AgentsPage } from "./src/agents-page.tsx";
import { AccountsPage } from "./src/page.tsx";

export default function setup(host: Host) {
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
        <AccountsPage
          {...props}
          panels={host.panels}
          secretField={secretField}
        />
      </ConsolePage>
    ),
    title: "Connections",
  });
  host.pages.register({
    id: "connect-coding-agents",
    render: (props) => (
      <ConsolePage host={host}>
        <AgentsPage {...props} />
      </ConsolePage>
    ),
    title: "Coding agents",
  });
}
