// The greeter's page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. ConsolePage gives the page's atoms the tab's engine client.
import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import { configChangeId } from "iii-effect/client";

import { Page } from "./src/page.tsx";

/** Another greeting word: what the page showed before is not what greet says now. */
const POINTS_ELSEWHERE = [configChangeId("greeter")];

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "greeter",
    id: "greeter-greeting",
    render: (props) => (
      <ConsolePage forgetOn={POINTS_ELSEWHERE} host={host}>
        <Page {...props} />
      </ConsolePage>
    ),
    title: "Greeter",
  });
}
