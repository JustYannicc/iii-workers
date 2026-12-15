// Writes src/icons.ts from the simple-icons this package pins: `pnpm --filter service-logos generate`.
import { writeFileSync } from "node:fs";

import manifest from "../package.json" with { type: "json" };
import { installedIcons, render } from "./render.ts";

writeFileSync(
  new URL("../src/icons.ts", import.meta.url),
  render(installedIcons(), manifest.devDependencies["simple-icons"])
);
