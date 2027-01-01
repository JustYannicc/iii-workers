// A page's build leaves out the contracts nothing in the page uses, and changes none of the others.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { build } from "esbuild";
import { onTestFinished, test } from "vitest";

import {
  droppable,
  undescribed,
  unusedContracts,
} from "../src/unused-contracts.ts";

const Page = Schema.Struct({ page: Schema.Array(Schema.String) });
const CONTRACTS = `
const define = (spec: { readonly id: string }) => ({ ...spec });
const Shared = define({ id: "shared" }).id;
const Name = define({ id: "a name, ä" });
export const used = define({ id: "used::" + Name.id });
export const unused = define({ id: "unused::function" });
export const kinds = ["one", "two"] as const;
`;

const bundled = async (plugins: Parameters<typeof build>[0]["plugins"]) => {
  const root = mkdtempSync(path.join(tmpdir(), "unused-contracts-"));
  onTestFinished(() => {
    rmSync(root, { force: true, recursive: true });
  });
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "contracts.ts"), CONTRACTS);
  writeFileSync(
    path.join(root, "page.ts"),
    'import { kinds, used } from "./src/contracts.ts"; export const page = [used.id, ...kinds];'
  );
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    entryPoints: ["page.ts"],
    format: "esm",
    logLevel: "silent",
    plugins: plugins ?? [],
    write: false,
  });
  return outputFiles[0]?.text ?? "";
};

test("a contract the page never uses is not in it, and one it uses is what it was", async () => {
  const whole = await bundled([]);
  assert.match(whole, /unused::function/u, "esbuild alone keeps it");
  const text = await bundled([unusedContracts()]);
  assert.doesNotMatch(text, /unused::function/u);
  const { page } = Schema.decodeUnknownSync(Page)(
    await import(`data:text/javascript,${encodeURIComponent(text)}`)
  );
  assert.deepEqual(page, ["used::a name, ä", "one", "two"]);
});

test("only a const that a call makes is touched", () => {
  assert.equal(
    droppable(
      'const a = made(1);\nexport const b = [made(2)];\nlet c = made(3);\nexport const d = made("ä", made(4)), e = 5;\n'
    ),
    'const a = /* @__PURE__ */ (() => (made(1)))();\nexport const b = [made(2)];\nlet c = made(3);\nexport const d = /* @__PURE__ */ (() => (made("ä", made(4))))(), e = 5;\n'
  );
});

test("what a contract says to the engine and to agents is not in the page, and nothing else of it changes", () => {
  assert.equal(
    undescribed(
      'f({ description: "Lists, \\"all\\" of them.", id: "a::b", input: S({ description: text }) });\ng({\n  title: "A description: \\"x\\"",\n  description:\n    "Long, { one }",\n});\nconst description = "kept";\n'
    ),
    'f({ description: "", id: "a::b", input: S({ description: text }) });\ng({\n  title: "A description: \\"x\\"",\n  description: "",\n});\nconst description = "kept";\n'
  );
});
