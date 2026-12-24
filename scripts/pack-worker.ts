// Build the bundle the iii registry accepts for one worker: a .tar.gz with iii.worker.yaml,
// README.md, package.json, skills/ and dist/index.js at its root.
//   pnpm pack-worker greeter
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "rolldown";
import type { Plugin } from "rolldown";

import { pollId } from "../packages/iii-effect-adapters/src/changes.ts";
import {
  configChangeId,
  connectionsId,
  settingsContentId,
  settingsStatusId,
  uiContentId,
} from "../packages/iii-effect/src/ids.ts";
import { viewReaderId } from "../packages/iii-effect/src/view-spec.ts";
import { licencesOnly, refuseUnresolved } from "./bundle.ts";
import { gatewayBundle } from "./gateway-bundle.ts";
import { settingsAsset } from "./settings-asset.ts";
import { isOwnId } from "./stock-workers.ts";
import { tarball } from "./tarball.ts";
import { TEMPLATES } from "./templates.ts";
import { isEventId } from "./worker-docs.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [folder] = process.argv.slice(2);
if (folder === undefined || folder === "") {
  console.error("usage: pnpm pack-worker <worker-folder>");
  process.exit(2);
}

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "workers", folder);
const read = (file: string) => readFileSync(path.join(dir, file), "utf-8");

for (const file of [
  "iii.worker.yaml",
  "README.md",
  "package.json",
  "skills/SKILL.md",
]) {
  if (!existsSync(path.join(dir, file))) {
    fail(
      `workers/${folder}/${file} is missing; the registry and agents need it`
    );
  }
}

const packageJson: unknown = JSON.parse(read("package.json"));
const field = (key: string): string | undefined => {
  const value: unknown =
    typeof packageJson === "object" && packageJson !== null
      ? Object.entries(packageJson).find(([entry]) => entry === key)?.[1]
      : undefined;
  return typeof value === "string" ? value : undefined;
};
const missing = () =>
  fail(`workers/${folder}/package.json needs a name and a version`);
const name = field("name") ?? missing();
const version = field("version") ?? missing();

// The package name is the worker's name; every other place that states it must agree.
const manifest = read("iii.worker.yaml");
const stated = [
  ["iii.worker.yaml name", /^name:\s*(?<value>\S+)/mu.exec(manifest)],
  [
    "skills/SKILL.md name",
    /^name:\s*(?<value>\S+)/mu.exec(read("skills/SKILL.md")),
  ],
  ["README.md title", /^#\s+(?<value>\S+)/mu.exec(read("README.md"))],
] as const;
for (const [where, match] of stated) {
  if (match?.groups?.value !== name) {
    fail(
      `name differs: package.json says ${name}, ${where} says ${match?.groups?.value}`
    );
  }
}

// What a copy of a template must not keep: its function prefix, its name as a string (package,
// worker layer, service id) or its description. Naming a template in prose is fine: connect's
// README points at sample-service as an example.
const textFiles = (relative: string): string[] =>
  readdirSync(path.join(dir, relative), { withFileTypes: true }).flatMap(
    (entry) => {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        return ["node_modules", "build", "dist"].includes(entry.name)
          ? []
          : textFiles(child);
      }
      return /\.(?:ts|md|ya?ml|json|html)$/u.test(entry.name) ? [child] : [];
    }
  );
for (const template of TEMPLATES.filter((each) => each !== name)) {
  const templateDescription = /^description:\s*(?<value>.+)$/mu.exec(
    readFileSync(
      path.join(root, "workers", template, "iii.worker.yaml"),
      "utf-8"
    )
  )?.groups?.value;
  const leftover = new RegExp(
    String.raw`(?<![a-z0-9-])${template}::|"${template}"`,
    "u"
  );
  for (const file of textFiles(".")) {
    const text = read(file);
    if (leftover.test(text)) {
      fail(
        `workers/${folder}/${file} still names the template ${template}; this worker is ${name}`
      );
    }
    if (
      templateDescription !== undefined &&
      text.includes(templateDescription)
    ) {
      fail(
        `workers/${folder}/${file} still has the template's description; describe what ${name} does`
      );
    }
  }
}

// Every function README.md and SKILL.md document under this worker's prefix is in its contracts:
// the registry page and the skill describe what the worker offers, not what the template did.
// The worker's name is its prefix, and a router provider's `provider::<id>` (stock-workers.ts).
// iii-effect adds two functions of its own under its name: settings bring
// `<name>::on-config-change`, views bring `<name>::ui-read`; and a worker may serve one built from
// its name by hand (`${options.name}::on-log`), as check-worker also reads them.
// iii-effect-adapters' changes() adds `<event>::poll` and `<event>::poll::reset` (below).
const prefix = `${name}::`;
const built = textFiles("src").flatMap((file) =>
  [...read(file).matchAll(/`\$\{[\w.]*name\}::(?<rest>[a-z0-9:-]+)`/gu)].map(
    (match) => `${prefix}${match.groups?.rest ?? ""}`
  )
);
const configurable = existsSync(path.join(dir, "src/settings.ts"));
const added = [
  ...(configurable
    ? [configChangeId(name), settingsContentId(name), settingsStatusId(name)]
    : []),
  // layer() serves what the worker needs to be connected, from package.json.
  connectionsId(name),
  viewReaderId(name),
  // consolePage serves a ui/ page through it.
  ...(existsSync(path.join(dir, "ui")) ? [uiContentId(name)] : []),
  ...built,
];
const contracts: unknown = await import(
  pathToFileURL(path.join(dir, "src/contracts.ts")).href
);
const specs = Object.values(
  typeof contracts === "object" && contracts !== null ? contracts : {}
).flatMap((value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "input" in value &&
  "output" in value
    ? [value]
    : []
);
// An event served with changes() from iii-effect-adapters has its poll, `<event>::poll`, and the
// poll's reset, `<event>::poll::reset`, beside it.
const polled = textFiles("src").some((file) =>
  /from ["']iii-effect-adapters\/changes["']/u.test(read(file))
)
  ? specs.flatMap((spec) => {
      // The filter above kept only specs whose id is a string.
      const id = String(spec.id);
      return "private" in spec && spec.private === true && isEventId(id)
        ? [pollId(id), `${pollId(id)}::reset`]
        : [];
    })
  : [];
const offered = new Set([...specs.map((spec) => spec.id), ...added, ...polled]);

// Every view a contract names is a file in views/; each goes into the bundle as text.
const viewNames = new Set(
  specs.flatMap((spec) =>
    "view" in spec &&
    typeof spec.view === "object" &&
    spec.view !== null &&
    "name" in spec.view &&
    typeof spec.view.name === "string"
      ? [spec.view.name]
      : []
  )
);
const views: Record<string, string> = {};
for (const view of viewNames) {
  const file = `views/${view}.html`;
  if (!existsSync(path.join(dir, file))) {
    fail(
      `workers/${folder}/${file} is missing; a function in src/contracts.ts names view "${view}"`
    );
  }
  views[view] = read(file);
}
for (const file of ["README.md", "skills/SKILL.md"]) {
  for (const match of read(file).matchAll(
    /`(?<id>[a-z0-9-]+::[a-z0-9:_-]+)`/gu
  )) {
    const id = match.groups?.id ?? "";
    if (isOwnId(name, id) && !offered.has(id)) {
      fail(
        `workers/${folder}/${file} documents ${id}, which src/contracts.ts does not define`
      );
    }
  }
}
if (/^\s+setup:/mu.test(manifest)) {
  fail("scripts.setup is not allowed in a registry bundle");
}

const out = path.join(dir, "build");
rmSync(out, { force: true, recursive: true });
mkdirSync(path.join(out, "dist"), { recursive: true });

// A CommonJS module that reads a WebAssembly file beside itself (`path.join(__dirname,
// "core_bg.wasm")`, as wasm-bindgen's Node output does) has no `__dirname` in an ES module
// bundle. Such a module gets one that points at dist/ (`__iiiBundleDir`, from the banner), and
// its .wasm files are copied there. No other module changes.
const WASM_NAME = /["'`](?<file>[\w.-]+\.wasm)["'`]/gu;
const wasmFiles = new Map<string, string>();
const wasmBeside: Plugin = {
  name: "wasm-beside",
  transform: {
    filter: { code: "__dirname", id: /\.c?js$/u },
    handler: (source, id) => {
      const beside = [...source.matchAll(WASM_NAME)].flatMap((match) => {
        const file = match.groups?.file ?? "";
        return existsSync(path.join(path.dirname(id), file)) ? [file] : [];
      });
      if (beside.length === 0) {
        return null;
      }
      for (const file of beside) {
        const from = path.join(path.dirname(id), file);
        const known = wasmFiles.get(file);
        if (known !== undefined && known !== from) {
          fail(`two bundled modules load a WebAssembly file named ${file}`);
        }
        wasmFiles.set(file, from);
      }
      return { code: `var __dirname = __iiiBundleDir;\n${source}`, map: null };
    },
  },
};

const guards = name === "gateway" ? [gatewayBundle] : [];

// One self-contained file, so the bundle needs no install step.
const {
  output: [script],
} = await build({
  // Says how long plugins took, which is no problem of the worker's.
  checks: { bundlerTimings: false },
  // Paths in the bundle's comments are from the repository, wherever this runs.
  cwd: root,
  external: [
    // Optional native speed-ups of the WebSocket library; it runs without them.
    "bufferutil",
    "utf-8-validate",
    // The settings form's builder, for a worker run from its source: the packed script stands in.
    /\/scripts\/settings-asset\.ts$/u,
  ],
  input: path.join(dir, "src/index.ts"),
  onLog: refuseUnresolved,
  output: {
    banner:
      "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __iiiPathOf } from 'node:url'; const require = __cr(import.meta.url); const __iiiBundleDir = __iiiPathOf(new URL('.', import.meta.url));",
    codeSplitting: false,
    comments: licencesOnly,
    file: path.join(out, "dist/index.js"),
    format: "esm",
  },
  platform: "node",
  plugins: [wasmBeside, ...guards],
  transform: {
    // The views, read above: iii-effect serves them from here instead of from views/.
    define: {
      __IIIEFFECT_VIEWS__: JSON.stringify(views),
      "import.meta.settingsScript": JSON.stringify(
        configurable ? await settingsAsset(guards) : ""
      ),
    },
    target: "node24",
  },
});
const left = [...script.imports, ...script.dynamicImports].filter(
  (module) => !isBuiltin(module)
);
if (left.length > 0) {
  fail(`workers/${folder}'s bundle still imports ${left.join(", ")}`);
}
for (const [file, from] of wasmFiles) {
  cpSync(from, path.join(out, "dist", file));
}
for (const file of ["iii.worker.yaml", "README.md"]) {
  cpSync(path.join(dir, file), path.join(out, file));
}
// A worker with a page in iii's console (ui/, built by ui/build.mjs with @iii-dev/console-ui)
// ships the built files beside its code, where it reads them: ui/dist.
if (existsSync(path.join(dir, "ui/build.mjs"))) {
  execFileSync("node", ["build.mjs"], {
    cwd: path.join(dir, "ui"),
    stdio: "inherit",
  });
  cpSync(path.join(dir, "ui/dist"), path.join(out, "ui/dist"), {
    recursive: true,
  });
}
// A worker that drives a library of another language through a helper process (anki runs Anki's
// own Python library) ships that helper's source beside its code, where it reads it: python/.
if (existsSync(path.join(dir, "python"))) {
  cpSync(path.join(dir, "python"), path.join(out, "python"), {
    // Its cache and the virtual environment a developer made are this machine's, not the bundle's.
    filter: (source) => {
      const inside = path.relative(path.join(dir, "python"), source);
      return !inside
        .split(path.sep)
        .some((part) => ["__pycache__", ".venv"].includes(part));
    },
    recursive: true,
  });
}
// A worker that runs its tools in a container it starts (media) ships the image's recipe beside its
// code, so whoever installs it can build the image there: container/.
if (existsSync(path.join(dir, "container"))) {
  cpSync(path.join(dir, "container"), path.join(out, "container"), {
    // A file a finder or an editor left beside it is this machine's, not the recipe.
    filter: (source) => !path.basename(source).startsWith("."),
    recursive: true,
  });
}
// Agents read SKILL.md from the bundle; `registry publish --skills` publishes the same folder.
cpSync(path.join(dir, "skills"), path.join(out, "skills"), { recursive: true });
// The bundle's manifest: everything is in dist/index.js, so it declares no dependencies, and no
// `workspace:` range that only this repository can resolve.
writeFileSync(
  path.join(out, "package.json"),
  `${JSON.stringify(
    {
      description: /^description:\s*(?<value>.+)$/mu.exec(manifest)?.groups
        ?.value,
      license: field("license"),
      name,
      private: true,
      type: "module",
      version,
    },
    null,
    2
  )}\n`
);
// The agent-permissions file travels with the worker when it has one.
const permissions = "iii-permissions.yaml";
if (existsSync(path.join(dir, permissions))) {
  cpSync(path.join(dir, permissions), path.join(out, permissions));
}

// The same code packs to the same bytes, so a checksum says whether the code changed.
const bundle = path.join(dir, `${name}-${version}.tar.gz`);
writeFileSync(bundle, tarball(out));
console.log(bundle);
