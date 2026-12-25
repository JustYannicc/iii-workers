// Builds the console page with iii's shared driver: page.tsx, a managed pool's pool.tsx and
// styles.css into dist/, scoped to [data-iii-ui="gateway"], token-checked and linted strictly. It runs
// from any folder (pnpm pack-worker runs it from ui/): `root` is this file's folder.
//   node ui/build.mjs            (from workers/gateway; --watch rebuilds on change)
import { buildWorkerUi } from "@iii-dev/console-ui/build-worker-ui";

import { gatewayBundle } from "../../../scripts/gateway-bundle.ts";

// The folder from the module's own URL, without Node's path helpers: the type-aware lint reads
// this file with the page's browser tsconfig, which has no Node types.
const root = decodeURIComponent(new URL(".", import.meta.url).pathname);

await buildWorkerUi({
  entryPoints: ["page.tsx", "pool.tsx", "styles.css"],
  lint: { strict: true },
  plugins: [gatewayBundle],
  root,
  scope: "gateway",
});
