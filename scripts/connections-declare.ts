// Declares what each worker needs to be connected where it says nothing yet: package.json's
// `connections.needs` from what its source shows ("account" when it uses connect/service,
// "sign_in_by_hand" when it uses web-sessions/site, a key setting for each SecretRef setting),
// and `connections: manifest.connections` in its layer({ … }). Rerunnable: a worker that already
// declares is left alone. It prints what a person still has to judge: workers left with [],
// workers with more than one need, those that read an environment variable named like a key, and
// any whose layer it could not find.
//
//   node scripts/connections-declare.ts [<worker>…]   write
//   node scripts/connections-declare.ts --check       say what is left, change nothing
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { tsFiles } from "./contract-imports.ts";

const readPackage = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

const root = path.join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const checking = args.includes("--check");
const named = args.filter((arg) => !arg.startsWith("--"));

type Need =
  | "account"
  | "sign_in_by_hand"
  | { readonly key: { readonly setting: string } };

interface Declared {
  readonly envKeys: readonly string[];
  readonly folder: string;
  readonly needs: readonly Need[];
  readonly wired: boolean;
}

const SECRET_SETTING =
  /(?:^|[\s{,])["']?(?<setting>\w+)["']?\s*:\s*(?:Schema\.\w+\(\s*)?SecretRef\b/gmu;
const ENV_READ = /env(?:\.|\[["'])(?<env>[A-Z][A-Z0-9_]*)/gu;
const KEY_LIKE = /KEY|TOKEN|SECRET|PASSWORD/u;
const LAYER_CALL = /(?<call>\blayer\(\{\n)(?<indent>\s*)/u;
const MANIFEST_IMPORT = /import manifest from "\.\.\/package\.json"/u;

const workers = readdirSync(path.join(root, "workers"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((folder) =>
    existsSync(path.join(root, "workers", folder, "package.json"))
  )
  .filter((folder) => named.length === 0 || named.includes(folder))
  .toSorted();

const sourcesOf = (dir: string) =>
  tsFiles(path.join(dir, "src")).map((file) => ({
    file,
    text: readFileSync(file, "utf-8"),
  }));

const needsOf = (
  sources: readonly { readonly file: string; readonly text: string }[]
): Need[] => {
  const text = sources.map((source) => source.text).join("\n");
  const settingsText = sources
    .flatMap((source) =>
      source.text.includes("defineSettings(") ||
      path.basename(source.file).includes("settings")
        ? [source.text]
        : []
    )
    .join("\n");
  const settings = [...settingsText.matchAll(SECRET_SETTING)].flatMap(
    ([, setting]) => (setting === undefined ? [] : [setting])
  );
  return [
    ...(/from ["']connect\/service["']/u.test(text)
      ? ["account" as const]
      : []),
    ...(/from ["']web-sessions\/site["']/u.test(text)
      ? ["sign_in_by_hand" as const]
      : []),
    ...[...new Set(settings)].map((setting) => ({ key: { setting } })),
  ];
};

/** Puts `connections: manifest.connections` first in the file's layer({ … }), if it has one. */
const wire = (
  sources: readonly { readonly file: string; readonly text: string }[]
) => {
  if (
    sources.some((source) =>
      source.text.includes("connections: manifest.connections")
    )
  ) {
    return true;
  }
  const at = sources.find(
    (source) =>
      LAYER_CALL.test(source.text) && MANIFEST_IMPORT.test(source.text)
  );
  if (at === undefined) {
    return false;
  }
  if (!checking) {
    writeFileSync(
      at.file,
      at.text.replace(
        LAYER_CALL,
        "$<call>$<indent>connections: manifest.connections,\n$<indent>"
      )
    );
  }
  return true;
};

const declare = (folder: string): Declared | undefined => {
  const dir = path.join(root, "workers", folder);
  const file = path.join(dir, "package.json");
  const pkg = readPackage(readFileSync(file, "utf-8"));
  const sources = sourcesOf(dir);
  const envKeys = [
    ...new Set(
      sources.flatMap((source) =>
        [...source.text.matchAll(ENV_READ)].flatMap(([, env]) =>
          env !== undefined && KEY_LIKE.test(env) ? [env] : []
        )
      )
    ),
  ];
  const wired = wire(sources);
  if ("connections" in pkg) {
    return wired ? undefined : { envKeys, folder, needs: [], wired };
  }
  const needs = needsOf(sources);
  if (!checking) {
    // After the package's identity, before what it runs: the same place in every worker.
    const entries = Object.entries(pkg);
    const before = entries.findIndex(([key]) => key === "exports");
    const at = before === -1 ? entries.length : before;
    const written = Object.fromEntries([
      ...entries.slice(0, at),
      ["connections", { needs }],
      ...entries.slice(at),
    ]);
    writeFileSync(file, `${JSON.stringify(written, null, 2)}\n`);
  }
  return { envKeys, folder, needs, wired };
};

const done = workers.flatMap((folder) => declare(folder) ?? []);
const list = (
  label: string,
  rows: readonly Declared[],
  show: (row: Declared) => string
) => {
  if (rows.length > 0) {
    process.stdout.write(`${label} (${rows.length}):\n`);
    for (const row of rows) {
      process.stdout.write(`  ${row.folder}${show(row)}\n`);
    }
  }
};
const verb = checking ? "would declare" : "declared";
process.stdout.write(`${verb} ${done.length} of ${workers.length} workers\n`);
list(
  "left with [], for a person to judge",
  done.filter((row) => row.needs.length === 0),
  () => ""
);
list(
  "more than one need",
  done.filter((row) => row.needs.length > 1),
  (row) => `: ${JSON.stringify(row.needs)}`
);
list(
  "reads an environment variable named like a key",
  done.filter((row) => row.envKeys.length > 0),
  (row) => `: ${row.envKeys.join(", ")}`
);
const unwired = done.filter((row) => !row.wired);
list(
  "no layer({ … }) beside a package.json import, wire by hand",
  unwired,
  () => ""
);
if (checking && done.length > 0) {
  process.exitCode = 1;
}
