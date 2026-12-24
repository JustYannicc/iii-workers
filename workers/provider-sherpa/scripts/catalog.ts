// Writes src/catalog.json from k2-fsa's `tts-models` and `asr-models` releases on GitHub: every
// Supertonic, Kokoro, Kitten and Piper bundle and Parakeet Ultra, by the release's own name (the model ids sherpa-onnx's apps share),
// with its size and SHA-256 as GitHub lists them. Run again when the release gains models:
//   pnpm --filter provider-sherpa catalog
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";

import { describe } from "../src/families.ts";
import type { CatalogEntry } from "../src/families.ts";

const RELEASES = ["tts-models", "asr-models"].map(
  (tag) =>
    `https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/${tag}`
);

const Release = Schema.Struct({ id: Schema.Int });

const Asset = Schema.Struct({
  browser_download_url: Schema.String,
  digest: Schema.NullOr(Schema.String),
  name: Schema.String,
  size: Schema.Int,
});

const Assets = Schema.Array(Asset);

/** GitHub's JSON at `url`, as text. */
const getJson = async (url: string): Promise<string> => {
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json" },
  });
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  return await response.text();
};

/** The release's assets from page `page` on; GitHub lists 100 a page. */
const assetsFrom = async (
  release: number,
  page: number
): Promise<readonly (typeof Asset.Type)[]> => {
  const batch = Schema.decodeUnknownSync(Schema.fromJsonString(Assets))(
    await getJson(
      `https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/${release}/assets?per_page=100&page=${page}`
    )
  );
  if (batch.length < 100) {
    return batch;
  }
  return [...batch, ...(await assetsFrom(release, page + 1))];
};

const assets = async (url: string) => {
  const release = Schema.decodeUnknownSync(Schema.fromJsonString(Release))(
    await getJson(url)
  );
  return await assetsFrom(release.id, 1);
};

const entries: CatalogEntry[] = [];
const released = await Promise.all(RELEASES.map(assets));
for (const asset of released.flat()) {
  const id = asset.name.replace(/\.tar\.bz2$/u, "");
  const sha256 = asset.digest?.replace(/^sha256:/u, "") ?? "";
  if (id === asset.name || !/^[0-9a-f]{64}$/u.test(sha256)) {
    continue;
  }
  const described = describe(id);
  if (described !== undefined) {
    entries.push({
      ...described,
      bytes: asset.size,
      id,
      sha256,
      url: asset.browser_download_url,
    });
  }
}
entries.sort((a, b) => a.id.localeCompare(b.id));
const out = new URL("../src/catalog.json", import.meta.url);
writeFileSync(
  out,
  `[\n${entries.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`
);
// In the repository's own format, so running this again changes only what the release changed.
execFileSync("pnpm", ["exec", "oxfmt", fileURLToPath(out)], {
  stdio: "inherit",
});
console.log(`provider-sherpa: ${entries.length} models in src/catalog.json`);
