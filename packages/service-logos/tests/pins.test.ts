import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { test } from "vitest";

import { MAX_INPUT_BYTES, pinnedText, readInput } from "../scripts/blob.ts";
import { encoded, logos, svgl, verifyPin } from "../scripts/pins.ts";

test("every vendored SVG and the licence reject a mismatched Git blob", () => {
  const files = Object.values(svgl.marks).flatMap((mark) =>
    "dark" in mark ? [mark.light, mark.dark] : [mark.light]
  );
  const sets = [
    ["svgl", [...files, { file: "LICENSE", blob: svgl.licenseBlob }]],
    [
      "logos",
      Object.entries(logos.files).map(([file, { blob }]) => ({ file, blob })),
    ],
  ] as const;
  for (const [folder, entries] of sets) {
    for (const entry of entries) {
      assert.ok(pinnedText(folder, entry).length > 0, entry.file);
      assert.throws(
        () => pinnedText(folder, { ...entry, blob: "0".repeat(40) }),
        /differs from pinned blob/u,
        entry.file
      );
    }
  }
});

test("each manifest binds the URLs and the blob even when its replacement file matches", () => {
  verifyPin("svgl", encoded(svgl));
  verifyPin("logos", encoded(logos));
  for (const field of ["brandUrl", "url"] as const) {
    const changed = structuredClone(svgl);
    changed.marks.obsidian[field] = "https://example.org";
    assert.throws(() => {
      verifyPin("svgl", encoded(changed));
    }, /svgl-pin.json differs/u);
  }
  const changed = structuredClone(svgl);
  changed.marks.gmail.light.blob = svgl.marks.x.light.blob;
  assert.throws(() => {
    verifyPin("svgl", encoded(changed));
  }, /svgl-pin.json differs/u);
  const other = structuredClone(logos);
  other.files["exa-icon.svg"].blob = logos.files["firecrawl-icon.svg"].blob;
  assert.throws(() => {
    verifyPin("logos", encoded(other));
  }, /logos-pin.json differs/u);
});

test("the bounded file reader accepts the limit and refuses the next byte", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "logo-input-"));
  try {
    const file = pathToFileURL(path.join(dir, "large.svg"));
    writeFileSync(file, Buffer.alloc(MAX_INPUT_BYTES));
    assert.equal(readInput(file).length, MAX_INPUT_BYTES);
    writeFileSync(file, Buffer.alloc(MAX_INPUT_BYTES + 1));
    assert.throws(() => readInput(file), /large\.svg.*65536/u);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
