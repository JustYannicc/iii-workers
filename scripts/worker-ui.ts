// The rules for a worker's interfaces: what a page in iii's console, a view or an app needs from
// the worker it belongs to. A page calls its worker's functions with the worker's own contracts,
// so the contracts must reach a browser: no Node on the way there.
import { existsSync } from "node:fs";
import path from "node:path";

import { build } from "esbuild";

import { pendingFiles, tsFiles } from "./contract-imports.ts";
import { isRecord } from "./worker-shape.ts";

/** The module an esbuild error could not resolve, if that is what it says. */
const unresolved = (text: string) =>
  /Could not resolve "(?<module>[^"]+)"/u.exec(text)?.groups?.module;

/** Why src/contracts.ts does not bundle for a browser: modules it cannot reach there, and other errors. */
const browserBlockers = async (contracts: string) => {
  try {
    await build({
      bundle: true,
      entryPoints: [contracts],
      format: "esm",
      logLevel: "silent",
      platform: "browser",
      write: false,
    });
    return { modules: [], others: [] };
  } catch (error) {
    // esbuild fails with a BuildFailure, whose `errors` each have a `text`.
    const found: unknown[] =
      isRecord(error) && Array.isArray(error.errors) ? error.errors : [error];
    const texts = found.map((one) =>
      isRecord(one) && typeof one.text === "string" ? one.text : String(one)
    );
    return {
      modules: [
        ...new Set(
          texts.flatMap((text) => {
            const module = unresolved(text);
            return module === undefined ? [] : [module];
          })
        ),
      ].toSorted(),
      others: texts.filter((text) => unresolved(text) === undefined),
    };
  }
};

/** The problems of a worker's interfaces; a worker without ui/ has only the import rule. */
export const uiProblems = async (dir: string) => {
  const imports = pendingFiles(tsFiles(path.join(dir, "src"))).map(
    (file) =>
      `${path.relative(dir, file)} imports from "iii-effect" what "iii-effect/contract" has. Fix: node scripts/contract-imports.ts`
  );
  if (!existsSync(path.join(dir, "ui"))) {
    return imports;
  }
  const { modules, others } = await browserBlockers(
    path.join(dir, "src/contracts.ts")
  );
  return [
    ...imports,
    ...(modules.length === 0
      ? []
      : [
          `its page cannot import src/contracts.ts: in a browser it reaches ${modules.join(", ")}. Fix: contracts import from "iii-effect/contract" and other contract modules, never from a module that needs Node`,
        ]),
    ...(others.length === 0
      ? []
      : [
          `src/contracts.ts does not bundle for its page: ${others.join("; ")}`,
        ]),
  ];
};
