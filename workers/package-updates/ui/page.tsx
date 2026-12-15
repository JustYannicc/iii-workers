import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";

import { Page, Summary } from "./src/page.tsx";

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
  host.configForms.register("package-updates", () => (
    <ConsolePage host={host}>
      <Summary />
    </ConsolePage>
  ));
}
