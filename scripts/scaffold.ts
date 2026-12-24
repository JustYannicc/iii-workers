// Copy a template worker to workers/<name> and rename it, so the copy passes every check as it
// is. Used by new-worker (from workers/greeter) and new-service (from workers/sample-service).
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { requireInstallSpace } from "./free-space.ts";
import { LAYERS_WITHOUT_BACKEND, layersWithoutBackend } from "./layers.ts";
import { isPublished, LAYER_NOUNS, STOCK, TEMPLATES } from "./templates.ts";
import { withoutOptOut } from "./trace-payloads.ts";

export const root = path.resolve(import.meta.dirname, "..");

/** A worker name: lowercase letters, digits and dashes. */
export const isName = (name: string | undefined): name is string =>
  name !== undefined && /^[a-z][a-z0-9-]{0,31}$/u.test(name);

/**
 * Stop unless `name` is free: not one of iii's own workers, not a template, not published on the
 * registry by anyone. A worker is named for what it does, a service worker for its service; when
 * that word is taken, pick another plain word that still says it, never a product prefix.
 */
export const requireFree = async (
  name: string,
  options: { readonly layer?: boolean } = {}
): Promise<void> => {
  if (name.startsWith("signalbox-")) {
    stop(
      `name the worker for what it does, without a product prefix: ${name.slice("signalbox-".length)}`,
      1
    );
  }
  if (STOCK.includes(name)) {
    stop(
      `${name} is one of iii's own workers: an engine runs one worker per name, and the registry has it. Pick another plain word for what it does.`,
      1
    );
  }
  if (TEMPLATES.includes(name)) {
    stop(`${name} is a template's name`, 1);
  }
  if (LAYER_NOUNS.includes(name) && options.layer !== true) {
    stop(
      `${name} is a bare noun kept for a layer over many vendors: name a vendor's product <vendor>-<product>, such as google-${name}; a layer that other vendors' workers sit behind is started with --layer`,
      1
    );
  }
  const published = await isPublished(name);
  if (published === true) {
    stop(
      `${name} is published on the iii registry (https://iii.dev/registry/workers/${name}): names there are global. Pick another plain word for what it does.`,
      1
    );
  }
  if (published === undefined) {
    console.warn(
      `could not ask the registry whether ${name} is taken; check https://iii.dev/registry/workers/${name} before publishing`
    );
  }
};

/** Stop with a message for the person running the script. */
export const stop = (message: string, code = 2): never => {
  console.error(message);
  process.exit(code);
};

/** One line it is safe to put into YAML and TypeScript strings as it is. */
export const oneLine = (text: string, what: string): string => {
  if (/["\n]|: | #|^[-?:,[\]{}#&*!|>'%@`]/u.test(text)) {
    stop(
      `the ${what} is one line without double quotes, ": " or " #", and does not start with punctuation`
    );
  }
  return text;
};

/** The description in a template's manifest, which every copy replaces. */
const descriptionOf = (template: string): string => {
  const found = /^description:\s*(?<value>.+)$/mu.exec(
    readFileSync(
      path.join(root, "workers", template, "iii.worker.yaml"),
      "utf-8"
    )
  )?.groups?.value;
  return (
    found ?? stop(`workers/${template}/iii.worker.yaml has no description`, 1)
  );
};

/**
 * Copy workers/<template> to workers/<name>, put `description` where the template's stood, and
 * apply `renames` to every TypeScript, JavaScript module, CSS, Markdown, YAML, JSON and HTML file.
 * Then link and format it.
 */
/**
 * Makes the copy a layer: tagged `layer`, exporting `./backend` with a first contract its backends
 * serve, and listed in layers-without-backend.json until its first backend lands.
 */
const startLayer = (target: string, name: string) => {
  const manifestFile = path.join(target, "iii.worker.yaml");
  writeFileSync(
    manifestFile,
    readFileSync(manifestFile, "utf-8").replace(
      /^tags:\n/mu,
      "tags:\n  - layer\n"
    )
  );
  const packageFile = path.join(target, "package.json");
  writeFileSync(
    packageFile,
    readFileSync(packageFile, "utf-8").replace(
      '"exports": {\n',
      '"exports": {\n    "./backend": "./src/backend.ts",\n'
    )
  );
  writeFileSync(
    path.join(target, "src/backend.ts"),
    [
      `// What a backend of ${name} imports and serves: the layer's contracts for one backend, its`,
      `// ids \`${name}-<backend>::…\`. Replace the example with what ${name} calls on every backend.`,
      'import { Schema } from "effect";',
      'import { defineFunction } from "iii-effect/contract";',
      "",
      "export const backendContracts = (backend: string) => ({",
      "  describe: defineFunction({",
      `    description: \`What \${backend} is, for ${name}. ${name} calls it; call ${name}'s own functions rather than this.\`,`,
      `    id: \`${name}-\${backend}::describe\`,`,
      "    input: Schema.Struct({}),",
      "    internal: true,",
      "    output: Schema.Struct({ name: Schema.String }),",
      "    readOnly: true,",
      "  }),",
      "});",
      "",
    ].join("\n")
  );
  const listFile = path.join(root, LAYERS_WITHOUT_BACKEND);
  const listed = layersWithoutBackend(root);
  writeFileSync(
    listFile,
    `${JSON.stringify([...new Set([...listed, name])].toSorted(), null, 2)}\n`
  );
};

export const scaffold = (options: {
  readonly template: string;
  readonly name: string;
  readonly description: string;
  readonly renames: readonly (readonly [RegExp | string, string])[];
  /** A layer over many vendors: its manifest is tagged `layer`, which lets it take a bare noun. */
  readonly layer?: boolean;
}) => {
  const { name, template } = options;
  const source = path.join(root, "workers", template);
  const target = path.join(root, "workers", name);
  if (existsSync(target)) {
    stop(`workers/${name} already exists`, 1);
  }
  // Its install, at the end, would refuse and leave half a worker behind.
  try {
    requireInstallSpace(`the install for workers/${name}`);
  } catch {
    process.exit(1);
  }
  // The description goes in through a placeholder, after the template's renames, so they never
  // touch what the person wrote.
  const placeholder = "\u0000description\u0000";
  const renames: (readonly [RegExp | string, string])[] = [
    [descriptionOf(template), placeholder],
    ...options.renames,
    [placeholder, options.description],
  ];
  // ui/dist is the built page: each copy builds its own.
  const skipped = new Set(["node_modules", "build", "dist"]);
  cpSync(source, target, {
    filter: (from) =>
      !skipped.has(path.basename(from)) && !from.endsWith(".tar.gz"),
    recursive: true,
  });
  const rename = (relative: string) => {
    for (const entry of readdirSync(path.join(target, relative), {
      withFileTypes: true,
    })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        rename(child);
      } else if (/\.(?:tsx?|mjs|css|md|ya?ml|json|html)$/u.test(entry.name)) {
        const file = path.join(target, child);
        let text = readFileSync(file, "utf-8");
        for (const [from, to] of renames) {
          // A function, so a $ in a name or description is taken as it is.
          text = text.replaceAll(from, () => to);
        }
        writeFileSync(file, text);
      }
    }
  };
  rename(".");
  // A template may leave trace payloads on (the greeter holds nothing of a person's); a copy is a
  // new worker, so its payloads start off.
  const entry = path.join(target, "src", "index.ts");
  writeFileSync(entry, withoutOptOut(readFileSync(entry, "utf-8")));
  // A new worker starts at its first version.
  const packageFile = path.join(target, "package.json");
  writeFileSync(
    packageFile,
    readFileSync(packageFile, "utf-8").replace(
      /"version": "[^"]+"/u,
      '"version": "0.0.1"'
    )
  );
  if (options.layer === true) {
    startLayer(target, name);
  }
  // Link the workspace packages for the new folder, and format it: renaming shifts table columns.
  // A new worker adds itself to the lockfile, which CI's default frozen install would refuse.
  execFileSync(
    "pnpm",
    [
      "install",
      "--prefer-offline",
      "--no-frozen-lockfile",
      "--reporter=silent",
    ],
    {
      cwd: root,
      stdio: "inherit",
    }
  );
  execFileSync("pnpm", ["exec", "oxfmt", `workers/${name}`], {
    cwd: root,
    stdio: "inherit",
  });
};
