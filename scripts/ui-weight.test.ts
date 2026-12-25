import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Option } from "effect";
import { onTestFinished, test } from "vitest";

import {
  formWeightProblems,
  modulesIn,
  NEW_PAGE,
  pageWeightProblems,
  raisedWeights,
  readWeights,
  scriptsIn,
  WEIGHT_FILE,
  weightProblems,
} from "./ui-weight.ts";

const weights = Option.getOrThrow(
  readWeights(
    readFileSync(path.resolve(import.meta.dirname, "..", WEIGHT_FILE), "utf-8")
  )
);

test("a page at its limit passes, and one kB more does not", () => {
  assert.deepEqual(weightProblems("its page", 300, 300, true), []);
  const [problem, ...rest] = weightProblems("its page", 301, 300, true);
  assert.match(problem ?? "", /301 kB, over its limit of 300 kB/u);
  assert.deepEqual(rest, []);
});

test("a limit follows a page that got much lighter, and only if it is listed", () => {
  const [problem] = weightProblems("its page", 200, 300, true);
  assert.match(problem ?? "", /lower it to 220/u);
  assert.deepEqual(weightProblems("its page", 200, 300, false), []);
  assert.deepEqual(weightProblems("its page", 250, 300, true), []);
});

const everywhere = () => true;

test("limits only go down, and a new page starts under the limit for one", () => {
  const before = { form: 26, pages: { inbox: 400 } };
  assert.deepEqual(
    raisedWeights(
      { form: 25, pages: { inbox: 390, notes: NEW_PAGE } },
      before,
      everywhere
    ),
    []
  );
  const raised = raisedWeights(
    { form: 27, pages: { inbox: 401, notes: NEW_PAGE + 1 } },
    before,
    everywhere
  );
  assert.equal(raised.length, 3);
  assert.match(raised.join("\n"), /inbox from 400 to 401/u);
});

test("a page leaves the list only with its worker, since a new one's limit may be higher", () => {
  const before = { form: 26, pages: { inbox: 300 } };
  const now = { form: 26, pages: {} };
  const [problem, ...rest] = raisedWeights(now, before, everywhere);
  assert.match(problem ?? "", /no longer lists inbox.*300 or less/u);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    raisedWeights(now, before, () => false),
    []
  );
});

test("only files given to consolePage as modules are left out of a page's weight", () => {
  assert.deepEqual(
    [
      ...modulesIn(
        'const page = consolePage(new URL("../ui/dist/", import.meta.url), { modules: ["chart.js", "map.js"] });'
      ),
    ],
    ["chart.js", "map.js"]
  );
  assert.deepEqual(
    [...modulesIn('consolePage(dist, { "modules": ["chart.js"] as const });')],
    ["chart.js"]
  );
  for (const source of [
    'consolePage(new URL("../ui/dist/", import.meta.url)); const other = { modules: ["chart.js"] };',
    '// consolePage(dist, { modules: ["chart.js"] })\nconsolePage(dist);',
    'consolePage(dist), other(dist, { modules: ["chart.js"] });',
    "consolePage(dist, { modules: later });",
    'consolePage(dist, { [modules]: ["chart.js"] });',
    'consolePage(dist, { modules: ["page.js", "settings.js", "styles.css"] });',
  ]) {
    assert.deepEqual([...modulesIn(source)], [], source);
  }
});

/** A worker whose page's build writes `files`, each of so many bytes. */
const pageOf = (files: Record<string, number>, index: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), "ui-weight-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true });
  });
  mkdirSync(path.join(dir, "ui/dist"), { recursive: true });
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src/index.ts"), index);
  writeFileSync(
    path.join(dir, "ui/build.mjs"),
    `import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
for (const [file, size] of Object.entries(${JSON.stringify(files)})) {
  mkdirSync(path.dirname(\`dist/\${file}\`), { recursive: true });
  writeFileSync(\`dist/\${file}\`, "x".repeat(size));
}`
  );
  return dir;
};

test("a page is weighed as built: its files together, without its modules or an old build's", async () => {
  const dir = pageOf(
    { "chart.js": 900_000, "page.js": 440_000, "styles.css": 11_000 },
    'consolePage(dist, { modules: ["chart.js"] });'
  );
  const left = path.join(dir, "ui/dist/old.js");
  writeFileSync(left, "x".repeat(900_000));
  utimesSync(left, 0, 0);
  const [problem, ...rest] = await pageWeightProblems(dir, {
    form: 26,
    pages: {},
  });
  assert.match(problem ?? "", /its page is 451 kB, over its limit of 450 kB/u);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    await pageWeightProblems(dir, {
      form: 26,
      pages: { [path.basename(dir)]: 451 },
    }),
    []
  );
});

test("a build that leaves no page of its own is a problem, not a page of 0 kB", async () => {
  const dir = pageOf({ "styles.css": 11_000 }, "consolePage(dist);");
  const old = path.join(dir, "ui/dist/page.js");
  writeFileSync(old, "x".repeat(900_000));
  utimesSync(old, 0, 0);
  const [problem, ...rest] = await pageWeightProblems(dir, {
    form: 26,
    pages: { [path.basename(dir)]: 300 },
  });
  assert.match(problem ?? "", /wrote no ui\/dist\/page\.js/u);
  assert.deepEqual(rest, []);
  // Nor one that does not even make the folder.
  writeFileSync(path.join(dir, "ui/build.mjs"), "");
  rmSync(path.join(dir, "ui/dist"), { recursive: true });
  const [missing] = await pageWeightProblems(dir, { form: 26, pages: {} });
  assert.match(missing ?? "", /wrote no ui\/dist\/page\.js/u);
});

test("a build that was ended from outside does not pass for one that hung", async () => {
  const dir = pageOf({}, "");
  writeFileSync(
    path.join(dir, "ui/build.mjs"),
    'process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000);'
  );
  const [problem] = await pageWeightProblems(dir, { form: 26, pages: {} });
  assert.match(problem ?? "", /ended by SIGKILL/u);
});

test("a page that does not build says why", async () => {
  const dir = pageOf({}, "");
  writeFileSync(path.join(dir, "ui/build.mjs"), 'throw new Error("no sheet")');
  const [problem] = await pageWeightProblems(dir, { form: 26, pages: {} });
  assert.match(problem ?? "", /does not build[\s\S]*no sheet/u);
});

test("a script offered to another kind of console is weighed in place of page.js, not on top", async () => {
  const restricted =
    'consolePage(dist, restricted ? { modules: ["chart.js"], namespace: CONSOLE, script: "pool.js" } : {});';
  assert.deepEqual(scriptsIn("consolePage(dist)"), ["page.js"]);
  assert.deepEqual(scriptsIn(restricted).toSorted(), ["page.js", "pool.js"]);
  assert.deepEqual([...modulesIn(restricted)], ["chart.js"]);
  for (const source of [
    'consolePage(dist, own ? {} : { script: "pool.js" });',
    'consolePage(dist, { script: own ? "page.js" : "pool.js" });',
    'consolePage(dist, { ...(own ? {} : { script: "pool.js" }) });',
    'consolePage(dist, { ...(restricted && { script: "pool.js" }) });',
    'consolePage(dist, own || { script: "pool.js" });',
    'consolePage(dist, { script: named ?? "pool.js" });',
    'consolePage(dist, own ? { script: later } : { script: "pool.js" });',
  ]) {
    assert.deepEqual(
      scriptsIn(source).toSorted(),
      ["page.js", "pool.js"],
      source
    );
  }
  for (const source of [
    'consolePage(dist, { script: "pool.js", ...(own && { modules: [] }) });',
    'consolePage(dist, { script: "pool.js" });',
    'consolePage(dist, { ...{ script: "chart.js" }, script: "pool.js" });',
    'consolePage(dist, { script: "chart.js", ...{ script: "pool.js" } });',
  ]) {
    assert.deepEqual(scriptsIn(source), ["pool.js"], source);
  }
  assert.deepEqual(
    [
      ...modulesIn(
        'consolePage(dist, { modules: own ? ["chart.js" as const] : [far ? "map.js" : later] });'
      ),
    ],
    ["chart.js", "map.js"]
  );
  for (const source of [
    '// consolePage(dist, { script: "pool.js" })\nconsolePage(dist);',
    'consolePage(dist); other(dist, { script: "pool.js" });',
    "consolePage(dist, { script: pool });",
    'consolePage(dist, { script: "styles.css" });',
  ]) {
    assert.deepEqual(scriptsIn(source), ["page.js"], source);
  }
  const built = {
    "chart.js": 900_000,
    "page.js": 200_000,
    "pool.js": 290_000,
    "styles.css": 11_000,
  };
  const dir = pageOf(built, restricted);
  const [problem, ...rest] = await pageWeightProblems(dir, {
    form: 26,
    pages: { [path.basename(dir)]: 300 },
  });
  assert.match(problem ?? "", /its page is 301 kB, over its limit of 300 kB/u);
  assert.deepEqual(rest, []);
});

test("a file that ui/dist only links to counts with its own size", async () => {
  const dir = pageOf({}, "consolePage(dist);");
  writeFileSync(
    path.join(dir, "ui/build.mjs"),
    `import { rmSync, symlinkSync, writeFileSync } from "node:fs";
writeFileSync("sheet.css", "x".repeat(900_000));
writeFileSync("dist/page.js", "x".repeat(5000));
rmSync("dist/styles.css", { force: true });
symlinkSync("../sheet.css", "dist/styles.css");`
  );
  const [problem] = await pageWeightProblems(dir, { form: 26, pages: {} });
  assert.match(problem ?? "", /its page is 905 kB/u);
});

test("files in folders of ui/dist count, and a page may do without a page.js of its own", async () => {
  const dir = pageOf(
    { "pool/page.js": 200_000, "views/map.js": 101_000 },
    'consolePage(dist, { script: "pool/page.js" });'
  );
  const weigh = async (limit: number) =>
    await pageWeightProblems(dir, {
      form: 26,
      pages: { [path.basename(dir)]: limit },
    });
  const [problem] = await weigh(300);
  assert.match(problem ?? "", /its page is 301 kB/u);
  assert.deepEqual(await weigh(301), []);
});

test("a script that consolePage names and the build does not write is a problem", async () => {
  const dir = pageOf(
    { "page.js": 200_000 },
    'consolePage(dist, { script: "pool.js" });'
  );
  const [problem] = await pageWeightProblems(dir, { form: 26, pages: {} });
  assert.match(problem ?? "", /wrote no ui\/dist\/pool\.js/u);
});

test("the shared settings form is within its limit", async () => {
  assert.deepEqual(await formWeightProblems(weights), []);
});
