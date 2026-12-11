// Effect's packages as npm publishes them, for the step a version bump runs: which `@effect/*`
// packages exist on the installed `effect`'s line, and which modules each one's tarball declares.
// A tarball is data: its file names are read from its headers in memory, and nothing in it is
// unpacked, written or run. A version already listed in packages.ts is not downloaded again,
// since npm never changes a published version.
import { gunzipSync } from "node:zlib";

import { isRecord } from "../worker-shape.ts";
import { isEffectPackage, modulesOf } from "./installed.ts";
import type { Installed } from "./installed.ts";
import type { PackageEntry, Packages } from "./types.ts";

export const REGISTRY = "https://registry.npmjs.org/";

export interface Published {
  readonly version: string;
  readonly modules: readonly string[];
}

const BLOCK = 512;

const field = (block: Buffer, start: number, length: number) =>
  block
    .subarray(start, start + length)
    .toString("utf-8")
    .replace(/\0.*$/su, "");

/** The `path` record of a pax extended header, if it has one. */
const paxPath = (body: Buffer): string | undefined => {
  const records = body.toString("utf-8").split("\n");
  const found = records.find((record) => /^\d+ path=/u.test(record));
  return found?.slice(found.indexOf("=") + 1);
};

/** The names of the regular files in a .tar.gz, read from its headers alone. */
export const tarFiles = (gz: Buffer): string[] => {
  const tar = gunzipSync(gz);
  const names: string[] = [];
  let longName: string | undefined;
  for (let at = 0; at + BLOCK <= tar.length;) {
    const block = tar.subarray(at, at + BLOCK);
    if (block.every((byte) => byte === 0)) {
      break;
    }
    const size = Number.parseInt(field(block, 124, 12).trim() || "0", 8);
    const type = field(block, 156, 1);
    const body = tar.subarray(at + BLOCK, at + BLOCK + size);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      longName = paxPath(body);
    } else if (type === "L") {
      longName = body.toString("utf-8").replace(/\0.*$/su, "");
    } else if (type === "0" || type === "") {
      const prefix = field(block, 345, 155);
      const name = field(block, 0, 100);
      names.push(longName ?? (prefix === "" ? name : `${prefix}/${name}`));
      longName = undefined;
    } else if (type !== "g") {
      longName = undefined;
    }
  }
  return names;
};

/** The modules a published tarball declares; npm puts its files under one top folder. */
export const tarballModules = (name: string, gz: Buffer): string[] =>
  modulesOf(
    name,
    tarFiles(gz).map((file) => file.replace(/^(?:\.\/)?[^/]+\//u, ""))
  );

const stable = /^\d+\.\d+\.(?<patch>\d+)$/u;

const patchOf = (version: string) =>
  Number(stable.exec(version)?.groups?.patch ?? 0);

/** The newest release of a package on `line` (`4.2`), preferring its `latest` tag. */
export const versionOnLine = (
  versions: readonly string[],
  latest: string | undefined,
  line: string
): string | undefined => {
  const onLine = (version: string) =>
    stable.test(version) && version.startsWith(`${line}.`);
  if (latest !== undefined && onLine(latest)) {
    return latest;
  }
  return versions.filter(onLine).toSorted((a, b) => patchOf(b) - patchOf(a))[0];
};

/** `4.2` from `4.2.1`. */
export const lineOf = (version: string) =>
  version.split(".").slice(0, 2).join(".");

interface Fetcher {
  json: (url: string, accept?: string) => Promise<unknown>;
  bytes: (url: string) => Promise<Buffer>;
}

const answer = async (url: string, accept?: string) => {
  const response = await fetch(
    url,
    accept === undefined ? {} : { headers: { accept } }
  );
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response;
};

const fetcher: Fetcher = {
  bytes: async (url) => {
    const response = await answer(url);
    return Buffer.from(await response.arrayBuffer());
  },
  json: async (url, accept = "application/json") => {
    const response = await answer(url, accept);
    return await response.json();
  },
};

const record = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {};

/** How many requests to npm are in flight at once. */
const CONCURRENCY = 8;

/** `each` over `items`, at most CONCURRENCY at a time, results in order. */
const pooled = async <A, B>(
  items: readonly A[],
  each: (item: A) => Promise<B>
): Promise<B[]> => {
  const results: B[] = [];
  const queue = [...items.entries()];
  const worker = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [index, item] = next;
      // Each worker takes one item at a time on purpose: that is what bounds the pool.
      // oxlint-disable-next-line eslint/no-await-in-loop
      results[index] = await each(item);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
};

/** Every package in npm's `@effect` scope, and `effect`. */
const scopeNames = async (get: Fetcher): Promise<string[]> => [
  "effect",
  ...Object.keys(record(await get.json(`${REGISTRY}-/org/effect/package`)))
    .filter(isEffectPackage)
    .toSorted(),
];

/** One package's newest release on `line`, with the modules its tarball declares. */
const publishedOn = async (
  get: Fetcher,
  name: string,
  line: string,
  known: PackageEntry | undefined
): Promise<Published | undefined> => {
  const packument = record(
    await get.json(
      `${REGISTRY}${name.replace("/", "%2F")}`,
      "application/vnd.npm.install-v1+json"
    )
  );
  const versions = record(packument.versions);
  const { latest } = record(packument["dist-tags"]);
  const version = versionOnLine(
    Object.keys(versions),
    typeof latest === "string" ? latest : undefined,
    line
  );
  if (version === undefined) {
    return undefined;
  }
  if (known?.version === version) {
    return {
      modules: known.modules.filter((module) => module !== name),
      version,
    };
  }
  const { tarball } = record(record(versions[version]).dist);
  if (typeof tarball !== "string") {
    throw new TypeError(`${name}@${version} names no tarball`);
  }
  return { modules: tarballModules(name, await get.bytes(tarball)), version };
};

/** Every Effect package published on `line`, by name. */
export const publishedPackages = async (
  line: string,
  packages: Packages,
  get: Fetcher = fetcher
): Promise<Map<string, Published>> => {
  const names = await scopeNames(get);
  const found = await pooled(
    names,
    async (name) =>
      [name, await publishedOn(get, name, line, packages[name])] as const
  );
  return new Map(
    found.flatMap(([name, published]) =>
      published === undefined ? [] : [[name, published] as const]
    )
  );
};

/** The modules packages.ts should list for a published package: the root entry stays if listed. */
const expectedModules = (
  name: string,
  published: Published,
  listed: PackageEntry | undefined
) =>
  [
    ...(listed?.modules.includes(name) === true ? [name] : []),
    ...published.modules,
  ].toSorted();

/** How packages.ts differs from what npm publishes on the line, one line each. */
export const registryReport = (
  packages: Packages,
  published: ReadonlyMap<string, Published>,
  line: string
): string[] => [
  ...[...published].flatMap(([name, release]) => {
    const listed = packages[name];
    if (listed === undefined) {
      return [
        `${name} ${release.version} is on npm and not in packages.ts (${release.modules.length} modules)`,
      ];
    }
    const want = new Set(expectedModules(name, release, listed));
    const have = new Set(listed.modules);
    return [
      ...(listed.version === release.version
        ? []
        : [
            `${name} is ${release.version} on npm and ${listed.version} in packages.ts`,
          ]),
      ...[...want]
        .filter((module) => !have.has(module))
        .map((module) => `${module} is new in ${name} ${release.version}`),
      ...[...have]
        .filter((module) => !want.has(module))
        .map((module) => `${module} is gone from ${name} ${release.version}`),
    ];
  }),
  ...Object.keys(packages)
    .filter((name) => !published.has(name))
    .map((name) => `${name} has no release on ${line} on npm`),
];

/**
 * packages.ts brought up to npm for every package the workspace does not install; installed
 * packages are the check's to compare with their files. PLACEMENTS is left alone, so the check
 * fails until a person places each new module.
 */
export const updatedPackages = (
  packages: Packages,
  published: ReadonlyMap<string, Published>,
  installed: ReadonlyMap<string, Installed>
): Record<string, PackageEntry> => {
  const next: Record<string, PackageEntry> = { ...packages };
  for (const [name, release] of published) {
    if (!installed.has(name)) {
      next[name] = {
        ...packages[name],
        installed: false,
        modules: expectedModules(name, release, packages[name]),
        version: release.version,
      };
    }
  }
  return next;
};

/**
 * packages.ts's source with PACKAGES written anew: what comes before the declaration and after
 * the object is kept as it was. Run the formatter over the result.
 */
export const packagesSource = (current: string, packages: Packages): string => {
  const lines = current.split("\n");
  const declared = lines.findIndex((line) =>
    /^export const PACKAGES\b/u.test(line)
  );
  const start = lines.findIndex(
    (line, index) =>
      declared !== -1 && index >= declared && /[=]\s*\{$/u.test(line)
  );
  const end = lines.findIndex(
    (line, index) => index > start && /^\}.*;$/u.test(line)
  );
  if (start === -1 || end === -1) {
    throw new Error(
      "packages.ts has no `export const PACKAGES … = {` ending in a line `};` to rewrite"
    );
  }
  const body = JSON.stringify(packages, null, 2).split("\n").slice(1, -1);
  return [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join(
    "\n"
  );
};
