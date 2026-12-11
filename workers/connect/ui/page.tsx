// Connect's page in iii's console, built by build.mjs into dist/page.js and served by
// src/console-ui.ts as the script asset connect/page.js (dist/styles.css is connect/styles.css).
// Every registration goes through `host`, so a hot reload or a disconnect takes it away again.
// ConsolePage gives the page's atoms (src/state.ts) the tab's engine client.
import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";

import { AccountsPage } from "./src/page.tsx";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "connect",
    // Page ids are one namespace across every worker's pages: gateway's Models page is "accounts".
    id: "connect-accounts",
    render: (props) => (
      <ConsolePage host={host}>
        <AccountsPage {...props} />
      </ConsolePage>
    ),
    title: "Accounts",
  });
}
