import type { Host } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import { registerSettings } from "iii-effect-ui/settings";

import { Summary } from "./src/page.tsx";

export default function setup(host: Host) {
  registerSettings(host, "package-updates", {
    children: (
      <ConsolePage host={host}>
        <Summary />
      </ConsolePage>
    ),
  });
}
