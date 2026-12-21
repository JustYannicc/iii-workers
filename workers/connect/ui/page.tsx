// Connect's page in iii's console, built by build.mjs into dist/page.js and served by
// src/console-ui.ts as the script asset connect/page.js (dist/styles.css is connect/styles.css).
// Every registration goes through `host`, so a hot reload or a disconnect takes it away again.
// ConsolePage gives the page's atoms (src/state.ts) the tab's engine client.
import {
  ConfirmDialog,
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
  useConfirm,
} from "@iii-dev/console-ui";
import type { Host } from "@iii-dev/console-ui";
import { useMemo } from "react";
import type { ReactNode } from "react";

import { registerPages } from "./src/register.tsx";
import { RowDialogs } from "./src/row-dialogs.ts";

const Confirmation = ({ children }: { children: ReactNode }) => {
  const { confirm, dialog } = useConfirm();
  const dialogs = useMemo(() => ({ confirm, ConfirmDialog }), [confirm]);
  return (
    <RowDialogs value={dialogs}>
      {dialog}
      {children}
    </RowDialogs>
  );
};

export default function setup(host: Host) {
  registerPages(host, {
    Confirmation,
    LiveRegion,
    PageHeader,
    PageMain,
    PageShell,
  });
}
