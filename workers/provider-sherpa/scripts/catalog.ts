// Writes src/catalog.json from k2-fsa's `tts-models` and `asr-models` releases on GitHub: every
// Supertonic, Kokoro, Kitten and Piper bundle and Parakeet Ultra, by the release's own name (the model ids sherpa-onnx's apps share),
// with its size and SHA-256 as GitHub lists them. Run again when the release gains models:
//   pnpm --filter provider-sherpa catalog
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";

import { describe } from "../src/families.ts";
import type { CatalogEntry, ModelFile } from "../src/families.ts";

const RELEASES = ["tts-models", "asr-models"].map(
  (tag) =>
    `https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/${tag}`
);

/**
 * Models fetched file by file: k2-fsa put another bundle of them in the release under the same
 * name more than once, and an address with a commit in it cannot change. The files are the ones
 * of the bundle that the commit holds, without its recordings to try it with (`test_wavs`).
 */
const FIXED = {
  "sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8": {
    files: [
      {
        bytes: 5303,
        path: "README.md",
        sha256:
          "a71c034be8a4809dbd68500be96e9ba5a263a5dd384a1736337f19b44d0b439e",
      },
      {
        bytes: 117_408,
        path: "bpe.vocab",
        sha256:
          "41d5e71b3591642eff088151efd7acd4e750124cc0054c8ba9fa3245187a4804",
      },
      {
        bytes: 11_845_274,
        path: "decoder.int8.onnx",
        sha256:
          "1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922",
      },
      {
        bytes: 653_312_951,
        path: "encoder.int8.onnx",
        sha256:
          "11c856ea0e80397aeff33bdb14ff80e7adf67d331da1797626a9c57b16aa1250",
      },
      {
        bytes: 6_355_277,
        path: "joiner.int8.onnx",
        sha256:
          "8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2",
      },
      {
        bytes: 93_939,
        path: "tokens.txt",
        sha256:
          "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
      },
    ],
    url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8/resolve/4b0343cafa24552cee726dedd0c36d7aaf97d87d",
  },
} satisfies Readonly<
  Record<string, { readonly url: string; readonly files: readonly ModelFile[] }>
>;

const fixedOf = (id: string) =>
  Object.entries(FIXED).find(([name]) => name === id)?.[1];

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
  const fixed = fixedOf(id);
  if (described !== undefined && fixed !== undefined) {
    const sums = fixed.files.map((file) => `${file.sha256}  ${file.path}\n`);
    entries.push({
      ...described,
      bytes: fixed.files.reduce((sum, file) => sum + file.bytes, 0),
      files: fixed.files,
      id,
      sha256: createHash("sha256").update(sums.join("")).digest("hex"),
      url: fixed.url,
    });
  } else if (described !== undefined) {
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
