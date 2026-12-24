// Where the Effect-patched tsrs runs, and how to start it: @effect/tsgo's launcher ships tsrs for
// some platforms only, and its platform package is an optional dependency that can fail to install.
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { Option, Schema } from "effect";

import { isRecord, readJson, text } from "./worker-shape.ts";

/** effect-tsgo's entry, from its package.json: the 0.x package may move it. */
export const EFFECT_TSGO = (() => {
  const manifest = createRequire(import.meta.filename).resolve(
    "@effect/tsgo/package.json"
  );
  const { bin } = readJson(manifest);
  return path.join(
    path.dirname(manifest),
    text(isRecord(bin) ? bin["effect-tsgo"] : bin)
  );
})();

const GlibcVersion = Schema.decodeUnknownOption(Schema.String);

/** Where @effect/tsgo ships tsrs (its launcher's list; it publishes other platform packages too). */
const TSRS_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
  "win32-x64",
  "win32-arm64",
]);

/** The tsrs build a platform needs: Linux builds are per C library, glibc ("gnu") or musl. */
export const tsrsTarget = (
  platform: string,
  arch: string,
  glibc: string | undefined
): string => {
  let libc = "";
  if (platform === "linux") {
    libc = glibc === undefined ? "-musl" : "-gnu";
  }
  return `${platform}-${arch}${libc}`;
};

/** Whether @effect/tsgo ships tsrs for `target`. */
export const shipsTsrs = (target: string) => TSRS_TARGETS.has(target);

/** Where tsrs runs: nothing to say, a platform to skip, or a build missing from node_modules. */
export interface TsrsHere {
  readonly skip?: string;
  readonly broken?: string;
}

/**
 * Where tsrs runs: `skip` names a platform @effect/tsgo ships no tsrs for; `broken` says its build
 * for this platform is missing from node_modules, which fails the check rather than pass unchecked.
 */
export const tsrsHere = (): TsrsHere => {
  const report: unknown = process.report.getReport();
  const header =
    isRecord(report) && isRecord(report.header) ? report.header : {};
  const target = tsrsTarget(
    process.platform,
    process.arch,
    // Node's report has the glibc it runs on, and nothing on musl.
    Option.getOrUndefined(GlibcVersion(header.glibcVersionRuntime))
  );
  if (!shipsTsrs(target)) {
    return {
      skip: `tsrs skipped on ${target}, for which @effect/tsgo ships no tsrs; tsc checks alone, without Effect's diagnostics.`,
    };
  }
  const platformPackage = `@effect/tsgo-${process.platform}-${process.arch}`;
  try {
    // From where pnpm keeps @effect/tsgo, beside its platform packages.
    createRequire(realpathSync(EFFECT_TSGO)).resolve(
      `${platformPackage}/package.json`
    );
    return {};
  } catch {
    return {
      broken: `${platformPackage} is not installed, though @effect/tsgo ships tsrs for ${target}: an optional dependency that failed to install. Fix: pnpm install`,
    };
  }
};

/**
 * How to start the Effect-patched tsrs: the binary effect-tsgo would start, found once, else
 * effect-tsgo itself. Starting effect-tsgo costs most of a second per project, which across every
 * project was most of CI's type check; the binary carries Effect's diagnostics on its own.
 */
export const tsrsCommand = (): readonly string[] => {
  const throughWrapper = [process.execPath, EFFECT_TSGO, "tsrs"];
  try {
    const version = /\(tsrs (?<version>[^,\s)]+)/u.exec(
      execFileSync(process.execPath, [EFFECT_TSGO, "tsrs", "--version"], {
        encoding: "utf-8",
      })
    )?.groups?.version;
    const manifest = createRequire(realpathSync(EFFECT_TSGO)).resolve(
      `@effect/tsgo-${process.platform}-${process.arch}/package.json`
    );
    const binary = path.join(
      path.dirname(manifest),
      "artifacts",
      "tsrs",
      version ?? "",
      process.platform === "win32" ? "tsrs.exe" : "tsrs"
    );
    return version !== undefined && existsSync(binary)
      ? [binary]
      : throughWrapper;
  } catch {
    return throughWrapper;
  }
};
