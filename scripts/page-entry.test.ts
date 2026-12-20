import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import { orphanedPageExceptions, pageScrollProblemsIn } from "./worker-ui.ts";

const root = mkdtempSync(path.join(tmpdir(), "page-entry-"));
afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});
const example = (name: string, files: Record<string, string>) => {
  const ui = path.join(root, name, "ui");
  mkdirSync(ui, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(ui, file)), { recursive: true });
    writeFileSync(path.join(ui, file), text);
  }
  return ui;
};

const entry =
  'import {Page} from "./src/page.tsx"; export default () => <Page />;';
const page = `
  import {PageMain} from "@iii-dev/console-ui";
  import {PageScroll} from "iii-effect-ui/react";
  export const Page = () => <PageMain><PageScroll>Rows</PageScroll></PageMain>;`;
const plain = "export const Page = () => <main>Rows</main>;";

test("an existing ui directory needs page.tsx even if a view contains a pane", () => {
  for (const ui of [
    example("empty", {}),
    example("no-entry", { "src/page.tsx": page }),
  ]) {
    assert.match(pageScrollProblemsIn(ui).join(""), /page\.tsx/u);
  }
});

test("a page entry requires one pane in its own JSX or its directly rendered view", () => {
  assert.deepEqual(
    pageScrollProblemsIn(example("inline", { "page.tsx": page })),
    []
  );
  assert.deepEqual(
    pageScrollProblemsIn(
      example("split", { "page.tsx": entry, "src/page.tsx": page })
    ),
    []
  );
  for (const ui of [
    example("plain", { "page.tsx": entry, "src/page.tsx": plain }),
    example("unrelated", { "page.tsx": plain, "src/page.tsx": page }),
    example("extra", { "page.tsx": page, "src/page.tsx": page }),
    example("unused", {
      "page.tsx":
        'import {Page} from "./src/page.tsx"; export default () => <main/>;',
      "src/page.tsx": page,
    }),
  ]) {
    assert.match(pageScrollProblemsIn(ui).join(""), /PageMain/u);
  }
});

test.each(["mts", "cts", "mjs", "cjs", "ts", "tsx", "js", "jsx"])(
  "re-exports in .%s are refused beside a valid page",
  (ext) => {
    for (const [i, statement] of [
      'export { "PageMain" as Pane } from "@iii-dev/console-ui";',
      'export { PageScroll as Body } from "iii-effect-ui/react";',
      'export * as UI from "@iii-dev/console-ui";',
      'export * as UI from "iii-effect-ui/react";',
    ].entries()) {
      const file = `barrel.${ext}`;
      const ui = example(`${ext}-${i}`, {
        "page.tsx": page,
        [file]: statement,
      });
      assert.ok(
        pageScrollProblemsIn(ui)
          .join("")
          .includes(`${file}: Use exactly one <PageMain>`),
        statement
      );
    }
  }
);

test("exceptions need a reason and an existing file that still fails the convention", () => {
  const ui = example("exception", { "page.tsx": plain });
  const file = path.relative(
    path.resolve(import.meta.dirname, ".."),
    path.join(ui, "page.tsx")
  );
  const check = (reason: string) =>
    pageScrollProblemsIn(ui, new Map([[file, reason]]));
  assert.match(check("").join(""), /reason/u);
  assert.match(check("  ").join(""), /reason/u);
  assert.deepEqual(check("The page supplies its own scrolling surface."), []);
  writeFileSync(path.join(ui, "page.tsx"), page);
  assert.match(check("Old layout").join(""), /stale/u);
  assert.match(
    pageScrollProblemsIn(ui, new Map([[`${file}.gone.ts`, "Old file"]])).join(
      ""
    ),
    /stale/u
  );
});

test("a removed worker cannot leave an exception behind", () => {
  const exceptions = new Map([["workers/old/ui/page.tsx", "Old layout"]]);
  assert.match(orphanedPageExceptions([], exceptions).join(""), /stale/u);
});
