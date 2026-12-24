// The gateway's page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage as the script asset gateway/page.js (dist/styles.css is gateway/styles.css).
// Every registration goes through `host`, so a hot reload or a disconnect takes it away again.
import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";

import { GatewayPage } from "./src/page.tsx";
import { forgetOn } from "./src/state.ts";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "gateway",
    id: "gateway-models",
    render: (props) => (
      <ConsolePage forgetOn={forgetOn} host={host}>
        <GatewayPage {...props} />
      </ConsolePage>
    ),
    title: "Models",
  });
}
