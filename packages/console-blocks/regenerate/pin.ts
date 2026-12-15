// registry-source/dashboardblocks/ is the free Dashboard Blocks registry's items, which
// `pnpm check:public` does not read (their example data holds made-up addresses). What holds them
// to something public is dashboardblocks-pin.json: a commit of the registry's public repository
// and the git blob id of each item there, under `public/r/base/`. tests/pin.test.ts checks every
// item against it without the network, so an item edited here, with or without src/generated,
// fails. `pnpm pin <commit>` writes it again after `pnpm record`: it fetches the commit's tree and
// refuses unless every item here is a file of that commit, byte for byte.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The registry's public repository, and where its built items are in it. */
export const REPOSITORY = "LGLabGreg/dashboardblocks";
export const ITEMS_PATH = "public/r/base";

export const items = fileURLToPath(
  new URL("../registry-source/dashboardblocks/base/", import.meta.url)
);
const pinFile = fileURLToPath(
  new URL("dashboardblocks-pin.json", import.meta.url)
);

export interface Pin {
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  /** Each item's file name, to its git blob id at the commit. */
  readonly files: Readonly<Record<string, string>>;
}

/** The git blob id of `bytes`, as `git hash-object` gives it. */
export const blobId = (bytes: Buffer): string =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

/** The items kept here, by file name. */
export const itemNames = (): string[] =>
  readdirSync(items).filter((name) => name.endsWith(".json"));

const isPin = (value: unknown): value is Pin =>
  typeof value === "object" &&
  value !== null &&
  "commit" in value &&
  typeof value.commit === "string" &&
  "files" in value &&
  typeof value.files === "object" &&
  value.files !== null;

export const readPin = (): Pin => {
  const parsed: unknown = JSON.parse(readFileSync(pinFile, "utf-8"));
  if (!isPin(parsed)) {
    throw new Error(`${pinFile} is not a pin`);
  }
  return parsed;
};

interface TreeEntry {
  readonly path: string;
  readonly sha: string;
  readonly type: string;
}

const isTreeEntry = (value: unknown): value is TreeEntry =>
  typeof value === "object" &&
  value !== null &&
  "path" in value &&
  typeof value.path === "string" &&
  "sha" in value &&
  typeof value.sha === "string" &&
  "type" in value &&
  typeof value.type === "string";

const treeOf = async (commit: string): Promise<TreeEntry[]> => {
  const response = await fetch(
    `https://api.github.com/repos/${REPOSITORY}/git/trees/${commit}?recursive=1`,
    { headers: { accept: "application/vnd.github+json" } }
  );
  if (!response.ok) {
    throw new Error(`the tree of ${commit}: ${response.status}`);
  }
  const body: unknown = await response.json();
  if (
    typeof body !== "object" ||
    body === null ||
    !("tree" in body) ||
    !Array.isArray(body.tree) ||
    ("truncated" in body && body.truncated === true)
  ) {
    throw new Error(`the tree of ${commit} came back incomplete`);
  }
  return body.tree.filter(isTreeEntry);
};

const pin = async (commit: string) => {
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    throw new Error("give the full 40-character commit sha");
  }
  const tree = await treeOf(commit);
  const upstream = new Map(
    tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => [entry.path, entry.sha])
  );
  const files: Record<string, string> = {};
  const differ: string[] = [];
  for (const name of itemNames().toSorted()) {
    const id = blobId(readFileSync(`${items}${name}`));
    if (upstream.get(`${ITEMS_PATH}/${name}`) !== id) {
      differ.push(name);
    }
    files[name] = id;
  }
  if (differ.length > 0) {
    throw new Error(
      `not the files of ${commit} under ${ITEMS_PATH}: ${differ.join(", ")}`
    );
  }
  const written: Pin = {
    commit,
    files,
    path: ITEMS_PATH,
    repository: REPOSITORY,
  };
  writeFileSync(pinFile, `${JSON.stringify(written, null, 2)}\n`);
};

if (import.meta.main) {
  await pin(process.argv[2] ?? "");
}
