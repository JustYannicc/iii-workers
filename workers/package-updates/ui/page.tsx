import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";

import { Page } from "./src/page.tsx";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "package-updates",
    id: "package-updates",
    render: (props) => (
      <ConsolePage host={host}>
        <Page {...props} />
      </ConsolePage>
    ),
    title: "Updates",
  });
}
