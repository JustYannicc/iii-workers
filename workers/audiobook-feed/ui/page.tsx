// The audiobook feed's page in iii's console, built by build.mjs into dist/page.js and served by
// consolePage in src/index.ts. Everything it registers goes through `host`, so a hot reload or a
// disconnect takes it away again. ConsolePage gives the page's atoms the tab's engine client.
import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";

import { Page } from "./src/page.tsx";

export default function setup(host: Host) {
  host.pages.register({
    configurationId: "audiobook-feed",
    id: "audiobook-feed-books",
    render: (props) => (
      <ConsolePage host={host}>
        <Page {...props} />
      </ConsolePage>
    ),
    title: "Audiobooks",
  });
}
