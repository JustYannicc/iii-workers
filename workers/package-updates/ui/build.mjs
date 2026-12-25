// Builds the page, settings form and styles with iii's shared driver. It runs
// from any folder (pnpm pack-worker runs it from ui/): `root` is this file's folder.
//   node ui/build.mjs            (from workers/package-updates; --watch rebuilds on change)
import { buildWorkerUi } from "@iii-dev/console-ui/build-worker-ui";
import { pageModules } from "iii-effect-ui/page-modules";

// The folder from the module's own URL, without Node's path helpers: the type-aware lint reads
// this file with the page's browser tsconfig, which has no Node types.
const root = decodeURIComponent(new URL(".", import.meta.url).pathname);

await buildWorkerUi({
  entryPoints: ["page.tsx", "settings.tsx", "styles.css"],
  lint: { strict: true },
  // The page itself, which the console loads when somebody opens it.
  plugins: [
    pageModules({
      modules: { "page-body.tsx": [] },
      scope: "package-updates",
    }),
  ],
  root,
  scope: "package-updates",
});
