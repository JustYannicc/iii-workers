// Builds the console page on console-blocks with iii's shared driver: page.tsx and styles.css into
// dist/page.js and dist/styles.css. The kit compiles Tailwind for the class names the page uses,
// every rule under [data-iii-ui="audiobook-feed"], ahead of styles.css; iii's checks still run
// (scoped sheet, known tokens, strict lint). It runs from any folder (pnpm pack-worker runs it
// from ui/): `root` is this file's folder.
//   node ui/build.mjs            (from workers/audiobook-feed; --watch rebuilds on change)
import { buildConsoleBlocksPage } from "console-blocks/build";
import { pageModules } from "iii-effect-ui/page-modules";

// The folder from the module's own URL, without Node's path helpers: the type-aware lint reads
// this file with the page's browser tsconfig, which has no Node types.
const root = decodeURIComponent(new URL(".", import.meta.url).pathname);

await buildConsoleBlocksPage({
  // The page itself, which the console loads when somebody opens it.
  plugins: [
    pageModules({ modules: { "page-body.tsx": [] }, scope: "audiobook-feed" }),
  ],
  root,
  scope: "audiobook-feed",
});
