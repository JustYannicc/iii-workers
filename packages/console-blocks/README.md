# console-blocks

[Dashboard Blocks](https://www.dashboardblocks.com)' free blocks and the [shadcn/ui](https://ui.shadcn.com) components under them, for a worker's page in iii's console, with the build that makes them work there: Tailwind compiled for the page's own class names, every rule under the page's `[data-iii-ui="<worker>"]`, and shadcn's colours, radii and type drawn from the console's tokens, so a page follows the console's light and dark with no theme code of its own.

```tsx
// ui/src/page.tsx: iii's frame, a column that scrolls, blocks inside the kit's <Blocks>
//   <PageShell><PageHeader title={title} … /><PageMain><PageScroll label={title}><Blocks>…</Blocks></PageScroll></PageMain></PageShell>
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import { ConnectionRow } from "console-blocks/blocks/settings";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import { PageScroll } from "iii-effect-ui/react";
```

```js
// ui/build.mjs
import { buildConsoleBlocksPage } from "console-blocks/build";
const root = decodeURIComponent(new URL(".", import.meta.url).pathname);
await buildConsoleBlocksPage({ root, scope: "<worker>" });
```

`workers/greeter` (a form, and a form in a sheet) and `workers/sample-service` (a service's account and its items) are pages on it.

## A worker's page adopts it in three lines

1. Add `"console-blocks": "workspace:*"` to the worker's `devDependencies`.
2. In `ui/build.mjs`, build with `buildConsoleBlocksPage({ root, scope })` from `console-blocks/build` in place of iii's `buildWorkerUi`.
3. Inside iii's `PageMain`, in `<PageScroll label={title}>` from `iii-effect-ui/react` (`PageMain` clips what overflows the pane, so the page scrolls only in a column of its own), draw with `console-blocks/blocks/*` and `console-blocks/ui/*` inside `<Blocks>` from `console-blocks/react`, and pass a read's state to a block with `blockState` from `console-blocks/state`. When the console moves focus into the active pane, it focuses the column marked `data-autofocus` if the column has mounted. Clicking anywhere in the column also puts focus inside it, so the keys scroll unless a control handles them. A page never takes focus by itself.

## What is here

| Import | What it is |
| --- | --- |
| `console-blocks/blocks/<name>` | Dashboard Blocks' free blocks and their parts: `settings` (`ConnectionRow`, `SettingsRow`), `settings/settings-04` (Integrations), `forms` (`FormSheet`, `FormSection`, `SaveBar`, `InlineEditField`), `forms/forms-01` (settings sections), `forms/forms-02` (a form in a sheet), `states/states-03` (a filtered table with nothing in it), `block-state` (`BlockStateProvider`, `BlockStateRows`, `BlockMessage`: loading, empty and error in place), `page-header`, `page-header/page-header-01`, `table`, `tag`, `status-label` and what they import |
| `console-blocks/ui/<name>` | shadcn's components (`base-nova`, on Base UI): avatar, badge, button, card, dropdown-menu, field, input, input-group, label, select, separator, sheet, switch, tabs, textarea |
| `console-blocks/choice-input` | `ChoiceInput`: a text field with a list of known values (`{ label, value }`, and `names` they are found by too) to pick from or type in; a value the list lacks is taken as typed |
| `console-blocks/copy-button` | `CopyButton`: copies a text and says **Copied**. Use it instead of the one in `blocks/settings`, which does nothing on a console opened at a plain http address, where the browser has no `navigator.clipboard`. `onCopied` is called once the text is there; for a button of one's own, `copyText` from `@iii-dev/console-ui/format` is the same copy |
| `console-blocks/react` | `Blocks`: the element a page's blocks are drawn in, the only place the kit's rules reach (`display: contents`) |
| `console-blocks/state` | `blockState(result, message)`: an Effect `AsyncResult` as a block's `status` and `errorMessage`. Data it has is drawn as data, also behind a failed read: `LastUpdate` from `iii-effect-ui/react` says how old it is |
| `console-blocks/build` | `buildConsoleBlocksPage`, the esbuild plugin it adds to `buildWorkerUi`, and its parts |
| `src/cli.ts` | The same build from the command line, for a page outside this repository's workers |

Both block paths are the files the shadcn CLI wrote, unedited, in `src/generated/`: nobody edits them, and a test holds them to the CLI's output (below). Pages read their types from `types/`, declarations tsc writes from them with the options they are written for (`tsconfig.generated.json`); a page's own code keeps the repository's strict options. Another test holds `types/` to what tsc writes.

States-04 (an error in place of a chart) is left out: it draws with Recharts, which no page here charts with yet.

## How a page is built

`buildConsoleBlocksPage` is iii's `buildWorkerUi`, so every check iii runs still runs, and a caller cannot loosen the sheet's: it is scoped (`assertScoped`, with no selector left global and keyframes named for the worker), and every design token it names is known (`checkTokens`, strict). The page's own files are linted strictly; `lint.allow` passes through, iii's own way to accept one finding on purpose, as on any page. It turns off one rule, `tailwind-in-worker`, which warns about Tailwind class names in a page: a page on the kit is drawn with them. With it off, nothing catches a Tailwind class outside `<Blocks>` (on `PageMain`, say), where the kit's rules do not reach: a page keeps its own class names inside `Blocks`. iii's design lint reads only the page's own folder, so the blocks, shadcn's and Dashboard Blocks' code as their CLI writes it, are not held to iii's design rules: they draw some icons at 14px, where iii's rules ask 16. It adds one esbuild plugin (`src/build.ts`):

- **The sheet.** Before each build it bundles the page once without writing, resolving as the build does (its working directory, externals, aliases, loaders, defines, injected files and tsconfig; the console's `workerUiExternalsPlugin(extraExternal)` and the plugins passed to `buildConsoleBlocksPage` run there too, so a plugin that writes or copies in `onEnd` checks for `write: false`), reads Tailwind's class names from the files the page really bundles (its own, the blocks it imports, and the code of this repository's packages it reaches, none of it from `node_modules` but the kit's), and compiles `src/theme.css` for them. Tailwind's theme is imported `inline reference`: each value is written into its utility and no theme variable is declared, so nothing shadows the console's own `--radius-*`, `--font-*` or `--text-*`. There is no preflight: the console resets the document already. What the blocks still need of a reset is the kit's own, scoped: `--spacing` for tw-animate-css's slide-ins, and shadcn's base border and outline colour, in the `base` layer, under every utility. lightningcss flattens nesting and PostCSS puts every selector under `[data-iii-ui="<worker>"]` (`:root`, `html` and `body` become the `Blocks` element), renames each `@keyframes` to `<worker>-blocks-<name>` along with the animations that name it, so none can meet the page's own `<worker>-…` in its `styles.css`, and drops Tailwind's layer order and its `properties` layer (`src/scope.ts`). `theme.css` imports Tailwind's utilities into no layer, so they beat the console's layered rules inside `Blocks`, and their selectors keep them from anything outside it. The sheet is the first import of the page's own `styles.css`, so the page's own imports and rules follow it; a page rule that should win over a block's utility is written within `Blocks` as the kit's are (`[data-iii-ui="<worker>"] [data-console-blocks] .mine`), since the kit's rules are the more specific.
- **Only inside `<Blocks>`.** iii's console draws its own components inside a page's scope too: the page's frame (`PageShell`, `PageHeader`) and, since iii's settings forms, the worker's settings form, whose rows carry Tailwind classes of the console's own sheet, responsive variants among them. A kit rule that reached them would win over theirs (it sits in no layer) and restyle them: the settings form's fields came out 188 px wide instead of 320. So every rule but shadcn's variables is written `[data-iii-ui="<worker>"] [data-console-blocks] …`, and reaches only what a page draws inside `Blocks` (`src/react.tsx`) and the popups drawn in the page's portal root, which carries the same mark. A console component put inside `Blocks` does take the kit's rules, so a page puts only blocks there. The kit's theme also changes nothing of Tailwind's but the colours, radii, fonts and the `md` and `lg` shadows it draws from the console's own tokens, and keeps Tailwind's own spacing and type scale, the one the console uses today (`accent` aside: shadcn's hover surface in the kit, the console's primary colour in the console).
- **The theme.** shadcn's variables (`--background`, `--card`, `--primary`, `--border`, `--radius`, `--chart-1…5`, …), set on the page's `Blocks`, are each one of the console's public tokens (`@iii-dev/console-ui/token-names`): the console defines its tokens from shadcn's names, and `theme.css` reads the same mapping the other way. The console has no chart colours, so `--chart-*` are its glyph colours. A few of Tailwind's own names are declared within `Blocks` too (`--color-card`, `--color-chart-1…5`, …), for blocks that name them in an arbitrary value. iii's token check counts every variable a sheet declares as known, so it would let a page's own rule outside `Blocks` name one, which has no value there: the plugin stops the build on such a rule instead, and the page names the console's token.
- **Popups.** Base UI draws a sheet, a select or a menu in a portal on `document.body`, outside the page's element, and has no setting for that container. The plugin swaps Base UI's one `document.body` fallback for a root of the page's own on `body` that carries its `data-iii-ui`, with the `Blocks` mark inside it (`src/portal.ts`), as iii's console keeps a worker's scope around its own portals. The build stops when Base UI's `FloatingPortal` holds that line other than exactly once, and a test holds that a page's bundle has the swapped line, so a Base UI that moves the file fails the kit's tests rather than drawing popups on `document.body`.
- **React.** Base UI imports `use-sync-external-store`'s CommonJS entry points, whose `require("react")` cannot reach the React the console serves through its import map. The plugin resolves them to ES modules (`src/sync-external-store.ts`).
- **A comma in a class name.** `assertScoped` splits a selector list at every comma, an escaped one in a class name (`[&>[role=checkbox],[role=radio]]:mt-px`) too, and would read the rest as a selector of its own. The plugin writes those commas as their hex escape, which names the same class.

When using `consoleBlocksPlugin` directly with esbuild, the scan takes the other plugins from that build. It skips their `onEnd` hooks so output checks run only on the actual build.

Two things of the sheet reach past the page, and neither restyles anything: the `@property --tw-*` registrations of Tailwind and tw-animate-css (each the same, against ade 1.14.1's sheet, as one the console registers itself: 55 for greeter's page, tw-animate-css's `--tw-enter-*`, `--tw-exit-*` and `--tw-animation-*` among them), and the kit's `base` layer, which joins the console's `base` layer, every rule in it under the page's `Blocks`.

### What it weighs

Minified, as the console loads them (React, the console's components and lucide come from its import map):

| Page | `page.js` | gzip | `styles.css` | gzip |
| --- | --: | --: | --: | --: |
| `workers/sample-service` (account row, items card) | 275 KB | 99 KB | 45 KB | 5.9 KB |
| `workers/greeter` (form, form in a sheet) | 323 KB | 111 KB | 72 KB | 8.8 KB |

The page's Effect atoms are most of it, as they were before the kit: 185 KB of Sample Service's page is Effect. The kit adds `cn`, shadcn's class merger (27 KB), the blocks' code, and the Base UI components a page uses; a sheet brings Base UI's dialog and focus handling. `service-logos` adds its 28 KB of marks wherever a page draws a logo.

## A page outside this repository

A page whose worker lives elsewhere (a Rust worker serving a folder through iii's `console-ui` crate, say), with blocks from a registry of its own, builds on the kit the same way:

1. **Depend on it by path**, so its TypeScript runs from where it lies: `"console-blocks": "link:<path to iii-workers>/packages/console-blocks"`, after `pnpm install` in this repository. A copy under `node_modules` (`file:`) would not run, since Node strips types only outside `node_modules`.
2. **Point shadcn's `ui` and `utils` aliases at the kit.** Blocks from any registry import `@/components/ui/<name>`, and most import `cn` from `@/lib/utils`; map both in the page's `tsconfig.json`, `"paths": { "@/components/ui/*": ["<path to console-blocks>/src/generated/ui/*"], "@/lib/utils": ["<path to console-blocks>/src/utils.ts"] }`, so the CLI finds the kit's copies there and esbuild bundles them. The kit's sheet and token mapping then reach those blocks too: they are compiled for the class names of every file the page bundles. A block that needs a shadcn component the kit lacks gets it added to `regenerate/items.ts` here, since shadcn's components are MIT.
3. **Draw the blocks inside `<Blocks>`** from `console-blocks/react`, the only place the kit's rules reach.
4. **Build it**: `node <path to console-blocks>/src/cli.ts --root <page folder> --out <out folder> --scope <worker>` (`--watch` rebuilds on change), or `buildConsoleBlocksPage({ root, outdir, scope })`. The folder holds `page.tsx` and `styles.css`; the out folder gets `page.js` and `styles.css`.

`tests/outside` is such a page, and `tests/build.test.ts` builds it.

## Licences

Dashboard Blocks' free blocks are MIT (https://github.com/LGLabGreg/dashboardblocks), as are shadcn/ui's components: `src/generated/LICENSE.md` keeps both notices. Only the free registry (`https://www.dashboardblocks.com/r/base/`) is ever fetched; the regeneration refuses any other path, so no Pro block (`@dashboardblocks-pro`) can come into this repository, which is public. `blocks/brand-logos` comes with Integrations' example data: the marks are their owners' trademarks; a page draws a service's logo with `service-logos` instead.

## Regenerate the blocks

`regenerate/` installs on its own (the shadcn CLI stays out of the repository's install), with the CLI pinned at `shadcn@4.23.1`. From it:

```sh
pnpm install
pnpm generate   # src/generated from registry-source/, on this machine
pnpm record     # the same, first fetching what registry-source/ lacks
pnpm pin <sha>  # dashboardblocks-pin.json from that commit of the registry's public repository
pnpm test       # src/generated is the CLI's output from registry-source/, and the free items are the pinned commit's, byte for byte
```

`generate.ts` runs `shadcn add` for every item in `items.ts` in a scratch copy of this package, against `registry.ts`, a server on 127.0.0.1 that answers from `registry-source/` and points the items' links back at itself, with package managers that install nothing; only `src/generated` is kept. `record` fetches a missing item from its registry first and keeps its bytes. To add a free block: name it in `items.ts`, `pnpm record`, then `pnpm --filter console-blocks types` from the repository and commit the three folders. To take a newer version of an item: delete its file under `registry-source/` and `pnpm record`; the diff of `src/generated` is the change.

`pnpm check:public` does not read `registry-source/dashboardblocks/` or `src/generated/` (the blocks' example data holds made-up addresses), so both are held to something public. `src/generated` is the CLI's output from `registry-source/`, byte for byte. The free items in `registry-source/dashboardblocks/base/` are held by `dashboardblocks-pin.json`: a commit of the registry's public repository ([LGLabGreg/dashboardblocks](https://github.com/LGLabGreg/dashboardblocks)) and each item's git blob id under `public/r/base/` there, which `tests/pin.test.ts` checks without the network, so an item edited here fails whatever else changed with it. After `pnpm record`, `pnpm pin <commit>` writes the pin again from that commit's tree and refuses unless every item is that commit's file byte for byte; a newer item the repository has not committed yet waits until it has.

`components.json` puts every alias under `console-blocks/generated`, a folder the repository's linter and formatter leave as the CLI wrote it; `console-blocks/ui/*` and `console-blocks/blocks/*` are the same files under shorter names.
