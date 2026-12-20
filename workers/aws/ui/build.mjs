// Builds the console page with iii's shared driver: page.tsx and styles.css into dist/page.js and
// dist/styles.css, scoped to [data-iii-ui="aws"], token-checked and linted strictly. It runs
// from any folder (pnpm pack-worker runs it from ui/): `root` is this file's folder.
//   node ui/build.mjs            (from workers/aws; --watch rebuilds on change)
import { buildConsoleBlocksPage } from "console-blocks/build";

// The folder from the module's own URL, without Node's path helpers: the type-aware lint reads
// this file with the page's browser tsconfig, which has no Node types.
const root = decodeURIComponent(new URL(".", import.meta.url).pathname);

await buildConsoleBlocksPage({ root, scope: "aws" });
