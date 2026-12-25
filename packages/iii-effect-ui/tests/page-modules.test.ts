// From JustYannicc/workers 44c09afe6a, ade/web/src/lib/console-ui-page-modules.test.ts (Apache-2.0),
// with the build going through the plugin.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { buildWorkerUi } from "@iii-dev/console-ui/build-worker-ui";
import { onTestFinished, test } from "vitest";

import {
  pageModules,
  sharedModuleProblems,
  stampPageModules,
} from "../src/page-modules.ts";

const bundle = (
  entryPoint: string,
  modules: Readonly<Record<string, number>>
) => ({
  bytes: 0,
  entryPoint,
  exports: [],
  imports: [],
  inputs: Object.fromEntries(
    Object.entries(modules).map(([file, bytesInOutput]) => [
      file,
      { bytesInOutput },
    ])
  ),
});

const zod = "../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/v4";
const outputs = {
  "dist/page-body.js": bundle("page-body.tsx", {
    "../../packages/console-ui/format.mjs": 10,
    [`${zod}/api.js`]: 10,
    "src/index.ts": 0,
    "src/page.tsx": 10,
    "src/rpc.ts": 10,
  }),
  "dist/page.js": bundle("page.tsx", {
    "../../packages/console-ui/format.mjs": 10,
    [`${zod}/core.js`]: 10,
    "page.tsx": 10,
    "src/index.ts": 0,
    "src/rpc.ts": 10,
  }),
};

test("what the script and the body may share is listed by file or by package", () => {
  assert.deepEqual(
    sharedModuleProblems(outputs, { "page-body.tsx": ["src/rpc.ts", "zod"] }),
    []
  );
});

test("a shared module that is not listed is named, and nothing that is harmless", () => {
  const [problem = "", ...rest] = sharedModuleProblems(outputs, {
    "page-body.tsx": ["zod"],
  });
  assert.deepEqual(rest, []);
  assert.match(problem, /dist\/page\.js and dist\/page-body\.js both contain/u);
  assert.deepEqual(problem.match(/^ {2}\S+$/gmu), ["  src/rpc.ts"]);
});

test("an entry that the build does not have is named", () => {
  const [problem, ...rest] = sharedModuleProblems(outputs, { "gone.tsx": [] });
  assert.match(problem ?? "", /gone\.tsx/u);
  assert.deepEqual(rest, []);
});

const stamp = (page: string, body: string) =>
  stampPageModules(
    [
      ["dist/page.js", page],
      ["dist/page-body.js", body],
    ],
    { modules: { "page-body.tsx": [] }, outputs, scope: "demo" }
  );

test("the script changes when only the body changed, and not otherwise", () => {
  const page = 'load("demo/page-body.js")\n';
  const [[file, first] = ["", ""]] = stamp(page, "one").stamped;
  assert.equal(file, "dist/page.js");
  assert.ok(first.startsWith(page));
  assert.notEqual(stamp(page, "two").stamped[0]?.[1], first);
  // Same body, same bytes: also when the script carries a stamp already.
  assert.equal(stamp(first, "one").stamped[0]?.[1], first);
});

test("a body that no script loads is named", () => {
  const { problems, stamped } = stamp('load("demo/pagebody.js")', "one");
  assert.deepEqual(stamped, []);
  assert.match(problems.join("\n"), /no script loads demo\/page-body\.js/u);
});

test("buildWorkerUi builds the body beside the script, and fails when it slides back", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "page-modules-"));
  onTestFinished(() => {
    rmSync(root, { force: true, recursive: true });
  });
  mkdirSync(path.join(root, "src"));
  const write = (file: string, text: string) => {
    writeFileSync(path.join(root, file), text);
  };
  const read = (file: string) =>
    readFileSync(path.join(root, "dist", file), "utf-8");
  write("styles.css", '[data-iii-ui="demo"] p { margin: 0 }');
  write("src/page.ts", 'export const Page = () => "the body"');
  write("page-body.tsx", 'export { Page as default } from "./src/page"');
  // The settings form is loaded without the page, so it may hold what the body holds.
  write(
    "settings.tsx",
    'import { Page } from "./src/page"\nexport default () => Page()'
  );
  const load = 'export default (host) => host.load("demo/page-body.js"';
  write("page.tsx", `${load})`);
  const build = async () =>
    await buildWorkerUi({
      entryPoints: ["page.tsx", "settings.tsx", "styles.css"],
      lint: false,
      plugins: [
        pageModules({ modules: { "page-body.tsx": [] }, scope: "demo" }),
      ],
      root,
      scope: "demo",
      watch: false,
    });

  await build();
  assert.doesNotMatch(read("page.js"), /the body/u);
  assert.match(
    read("page.js"),
    /\n\/\/ page module demo\/page-body\.js \w{16}\n$/u
  );
  assert.match(read("page-body.js"), /the body/u);

  write("page.tsx", `import { Page } from "./src/page"\n${load}, Page())`);
  await assert.rejects(build, /both contain:\s+src\/page\.ts/u);
});
