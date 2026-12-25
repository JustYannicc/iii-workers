// Connect's two pages themselves, built into dist/page-body.js. page.tsx has the console load them when
// somebody opens one. ConsolePage gives their atoms (src/state.ts) the tab's engine client.
import {
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
  useConfirm,
} from "@iii-dev/console-ui";
import type { PageBodyProps } from "iii-effect-ui/page-from-module";
import { useMemo } from "react";
import type { ReactNode } from "react";

import { ConnectPage } from "./src/connect-page.tsx";
import type { ConsoleUi, WhichPage } from "./src/connect-page.tsx";
import { RowDialogs } from "./src/row-dialogs.ts";
import { consoleOf } from "./src/sign-in-tab.ts";
import type { Opener } from "./src/sign-in-tab.ts";

/**
 * The tab a click opens, inside the click itself so no popup blocker stops it, handed to the
 * sign-in flow as the one it opens: the flow runs after the click has returned.
 */
const openedNow = (): Opener => {
  const tab = window.open("", "_blank");
  return {
    console: consoleOf(window.location),
    host: window.location.hostname,
    open: () => tab,
  };
};

const Confirmation = ({ children }: { children: ReactNode }) => {
  const { confirm, dialog } = useConfirm();
  const dialogs = useMemo(() => ({ confirm }), [confirm]);
  return (
    <RowDialogs value={dialogs}>
      {dialog}
      {children}
    </RowDialogs>
  );
};

const ui: ConsoleUi = {
  consoleAddress: () => consoleOf(window.location),
  openTab: openedNow,
  Confirmation,
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
};

const PageBody = (props: PageBodyProps & WhichPage) => (
  <ConnectPage {...props} ui={ui} />
);

export default PageBody;
