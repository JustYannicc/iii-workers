// theme.css draws shadcn's variables from the console's public tokens only, declares every
// theme variable the generated blocks name themselves, and none of the console's own.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { tokenNames } from "@iii-dev/console-ui/token-names";
import { test } from "vitest";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const consoleTokens = new Set<string>(tokenNames);

const themeCss = async () =>
  await readFile(path.join(src, "theme.css"), "utf-8");

/** What theme.css declares on the page: its `:root` block, which scope.ts puts on the page. */
const theme = async () => {
  const css = await themeCss();
  const root = css.slice(css.indexOf(":root {"), css.indexOf("@layer base"));
  const declared = new Map(
    [...root.matchAll(/(?<name>--[\w-]+):\s*(?<value>[^;]+);/gu)].map(
      (found) => [found.groups?.name ?? "", found.groups?.value ?? ""]
    )
  );
  return declared;
};

const generatedTexts = async () => {
  const folder = path.join(src, "generated");
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return await Promise.all(
    entries
      .filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
      .map(
        async (entry) =>
          await readFile(path.join(entry.parentPath, entry.name), "utf-8")
      )
  );
};

test("every variable theme.css reads is one of the console's public tokens or its own", async () => {
  const declared = await theme();
  const text = await themeCss();
  const css = text.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
  const read = [...css.matchAll(/var\((?<name>--[\w-]+)/gu)].map(
    (found) => found.groups?.name ?? ""
  );
  assert.ok(read.length > 0);
  assert.deepEqual(
    read.filter((name) => !(consoleTokens.has(name) || declared.has(name))),
    []
  );
});

test("the page declares none of the console's tokens, so they mean the same inside it", async () => {
  const declared = await theme();
  const shadowed = [...declared.keys()].filter((name) =>
    consoleTokens.has(name)
  );
  assert.deepEqual(shadowed, []);
});

test("every theme variable the blocks name themselves is declared", async () => {
  const declared = await theme();
  const texts = await generatedTexts();
  const named = new Set(
    texts.flatMap((text) =>
      [
        ...text.matchAll(
          // `var(--x)`, and Tailwind's `bg-(--x)`.
          /\((?<name>--(?:color|radius|shadow|font)-[\w-]+)/gu
        ),
      ].map((found) => found.groups?.name ?? "")
    )
  );
  const missing = [...named].filter(
    (name) => !(declared.has(name) || consoleTokens.has(name))
  );
  assert.deepEqual(missing, []);
});
