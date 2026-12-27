// Start a worker from the template: copy workers/greeter to workers/<name> and rename it, so the
// copy passes every check and packs as <name> with functions <name>::<verb>.
//   pnpm new-worker inbox ["What it does, in one sentence."] [--layer]
// --layer starts a layer other vendors' workers sit behind; only a layer may take a bare noun
// (`messages`, `calendar`, the list in scripts/templates.ts).
// A worker for an outside service's API is `pnpm new-service` instead.
import { isName, oneLine, requireFree, scaffold, stop } from "./scaffold.ts";

const layer = process.argv.includes("--layer");
const [givenName, given] = process.argv
  .slice(2)
  .filter((each) => each !== "--layer");
const name = isName(givenName)
  ? givenName
  : stop(
      'usage: pnpm new-worker <name> ["description"]   (name: lowercase letters, digits and dashes)'
    );
// Until it is rewritten the copy greets, so the default description says so truthfully.
const trimmed = given?.trim() ?? "";
const description = oneLine(
  trimmed === "" ? `Greets a name; the starting point of ${name}.` : trimmed,
  "description"
);

await requireFree(name, { layer });

scaffold({
  description,
  layer,
  name,
  // The template's name is its package, function prefix, folder, settings entry, manifest and
  // worker layer at once, and appears nowhere else.
  renames: [
    [/\bgreeter\b/gu, name],
    // The console page's title.
    [/\bGreeter\b/gu, `${name.charAt(0).toUpperCase()}${name.slice(1)}`],
    // What the template shows is about the template, not the copy.
    [/\n## What this template shows\n[\s\S]*$/gu, "\n"],
  ],
  template: "greeter",
});
console.log(`workers/${name} is ${name}, a renamed copy of the greeting template that
passes every check as it is. To make it yours, change:
  src/contracts.ts        the functions: ids ${name}::<verb>, typed input, output, failures
  src/greet.ts            their handlers (rename the file to what it does)
  src/settings.ts         what a person may tune, each with a default and a description; with
                          nothing to tune, delete it, its Layer.provide in src/index.ts, its
                          on-config-change line in iii-permissions.yaml, and say "No settings"
                          under README's Configuration
  src/index.ts            the functions served, and the worker's description
  views/greet.html        what an MCP host shows with greet's result; keep a view, rename it, or
                          delete views/ and the view: line in src/contracts.ts
  ui/                     its page in iii's console: ui/src/state.ts (atoms over the contracts),
                          ui/src/page.tsx (Dashboard Blocks from console-blocks, in iii's
                          frame), ui/page.tsx (its header, shown while the rest loads: keep
                          title, description and icon as the page has them); with no page,
                          delete ui/, the consolePage line in src/index.ts and the ui-content
                          permission
  tests/                  tests of the new handlers on testLayer
  iii.worker.yaml         description and tags (the description also in src/index.ts)
  README.md               the registry page, in iii's order: Install, Quickstart, Configuration,
                          then functions, permissions; links absolute
  skills/SKILL.md         when an agent should use it, every function one line (iii's skill-doc
                          rules: https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md)
  iii-permissions.yaml    which functions agents may call without approval
Before building, read the layer map in docs/iii-way.md: if a stock iii worker does the job, use it.
pnpm fix formats and fixes what it can; pnpm check, check:public, check:worker, typecheck and test
must pass. Each check:worker failure names its fix; docs/check-worker.md lists every rule.`);
