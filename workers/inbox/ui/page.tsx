// The Inbox page is registered with iii's console. ConsolePage gives its atoms the tab's engine
// client, while the host gives the page the console's supported chat navigation API.
import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";

import { Page } from "./src/page.tsx";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "inbox",
    id: "inbox-queue",
    render: (props) => (
      <ConsolePage host={host}>
        <Page host={host} {...props} />
      </ConsolePage>
    ),
    title: "Inbox",
  });
}
