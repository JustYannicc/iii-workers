import assert from "node:assert/strict";
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished, test } from "vitest";

import {
  foreignIds,
  lastDataProblems,
  pageBundle,
  pageBuildProblems,
  pageEntries,
  pageScrollProblems,
  uiProblems,
} from "./worker-ui.ts";

test("a page's own ids and its browser handlers pass; another worker's id is named, a mention in a sentence is not", () => {
  const bundle = `
    call("sample-service::items::list");
    on("iii::sample-ui::events");
    on(\`iii-effect-ui::changed::\${id}\`);
    const request = { id: "connect::request", description: "Sends a request through connect::accounts::get." };
  `;
  // The id in the description's sentence is prose; the contract's own id is not.
  assert.deepEqual(foreignIds(bundle, "sample-service"), ["connect::request"]);
  assert.deepEqual(foreignIds('call("greeter::greet")', "greeter"), []);
});

test("an id with capitals after its namespace is caught; one built while the page runs is not", () => {
  assert.deepEqual(foreignIds('call("connect::Request")', "sample-service"), [
    "connect::Request",
  ]);
  // The documented limit: what the bundle spells only at run time is not in its text.
  assert.deepEqual(
    foreignIds(
      `call(\`connect::\${verb}\`); call(["connect", "request"].join("::"));`,
      "sample-service"
    ),
    []
  );
});

test("a page on console-blocks builds with the kit; one on buildWorkerUi lints strictly with nothing off", () => {
  const kit =
    'import { buildConsoleBlocksPage } from "console-blocks/build";\nawait buildConsoleBlocksPage({ root, scope: "x" });';
  const plain =
    'import { buildWorkerUi } from "@iii-dev/console-ui/build-worker-ui";\nawait buildWorkerUi({ lint: { strict: true }, root, scope: "x" });';
  const blocks =
    'import { Blocks } from "console-blocks/react";\nimport { Button } from "console-blocks/ui/button";\nexport const Page = () => <Blocks><Button /></Blocks>;';
  assert.deepEqual(pageBuildProblems(kit, [blocks]), []);
  assert.deepEqual(
    pageBuildProblems(plain, ['import { Button } from "@iii-dev/console-ui";']),
    []
  );
  assert.match(
    pageBuildProblems(plain, [blocks]).join(""),
    /does not build with it/u
  );
  const loose = plain.replace(
    "{ strict: true }",
    '{ strict: true, disable: ["tailwind-in-worker"] }'
  );
  assert.match(
    pageBuildProblems(loose, []).join(""),
    /less than `lint: \{ strict: true \}`/u
  );
  // iii's checks of the sheet stay as iii sets them.
  for (const option of [
    'allowUnscopedSelectors: ["body"]',
    'keyframePrefixes: ["spin"]',
    "strictTokens: false",
  ]) {
    const loosened = plain.replace("root,", `root, ${option},`);
    assert.match(
      pageBuildProblems(loosened, []).join(""),
      /loosens iii's checks/u,
      option
    );
  }
  assert.deepEqual(
    pageBuildProblems(plain.replace("root,", "root, strictTokens: true,"), []),
    []
  );
  // Written as a shorthand property, an option counts the same.
  for (const [option, problem] of [
    ["allowUnscopedSelectors", /loosens iii's checks/u],
    ["strictTokens", /loosens iii's checks/u],
  ] as const) {
    const shorthand = `const ${option} = undefined;\n${plain.replace("root,", `root, ${option},`)}`;
    assert.match(pageBuildProblems(shorthand, []).join(""), problem, option);
  }
  const disableShorthand = plain.replace(
    "{ strict: true }",
    "{ strict: true, disable }"
  );
  assert.match(
    pageBuildProblems(disableShorthand, []).join(""),
    /less than `lint: \{ strict: true \}`/u
  );
  // `//` inside a string is no comment, so what follows it on the line is still read.
  const slashes = plain.replace(
    "root,",
    'root, define: { A: "a//" }, strictTokens: false,'
  );
  assert.match(
    pageBuildProblems(slashes, []).join(""),
    /loosens iii's checks/u
  );
  // A <Blocks> in a page's comment draws nothing.
  assert.match(
    pageBuildProblems(kit, [
      'import { Blocks } from "console-blocks/react";\nimport { Button } from "console-blocks/ui/button";\n// <Blocks> goes here later\nexport const Page = () => <Button />;',
    ]).join(""),
    /renders no <Blocks>/u
  );
  // A comment is still left out, a rule quoted in one counting for nothing.
  assert.deepEqual(
    pageBuildProblems(`// strictTokens: false\n${plain}`, []),
    []
  );
  // A script that builds with neither runs none of iii's checks, whatever it says.
  assert.match(
    pageBuildProblems(
      'import { build } from "esbuild";\nconst options = { lint: { strict: true } };\nawait build({ entryPoints: ["page.tsx"] });',
      []
    ).join(""),
    /calls neither/u
  );
});

test("a page on the kit draws inside <Blocks>, and the rule reads lint options as written", () => {
  const kit =
    'import { buildConsoleBlocksPage } from "console-blocks/build";\nawait buildConsoleBlocksPage({ root, scope: "x" });';
  const plain =
    'import { buildWorkerUi } from "@iii-dev/console-ui/build-worker-ui";\nawait buildWorkerUi({ lint: { strict: true }, root, scope: "x" });';
  const blocks =
    'import { Blocks } from "console-blocks/react";\nimport { Button } from "console-blocks/ui/button";\nexport const Page = () => <Blocks><Button /></Blocks>;';
  const bare = 'import { Button } from "console-blocks/ui/button";';
  // Blocks drawn outside <Blocks> get none of the kit's rules.
  assert.match(pageBuildProblems(kit, [bare]).join(""), /renders no <Blocks>/u);
  // A page of iii's own components does not build on the kit.
  assert.match(
    pageBuildProblems(kit, [
      'import { Button } from "@iii-dev/console-ui";',
    ]).join(""),
    /draws no block/u
  );
  // A page on the kit builds with it alone.
  const both = `${kit}\nawait buildWorkerUi({ lint: false, root, scope: "x" });`;
  assert.match(
    pageBuildProblems(both, [blocks]).join(""),
    /build with it alone/u
  );
  // A side-effect import of the kit counts as drawing with it.
  assert.match(
    pageBuildProblems(plain, ['import "console-blocks/ui/button";']).join(""),
    /does not build with it alone/u
  );
  // `allow` beside `strict`, in either order, is strict; a rule in a comment, `strict` in
  // another object, or lint turned off is not.
  const allowAfter = plain.replace(
    "{ strict: true }",
    '{ strict: true, allow: { radius: ["8px"] } }'
  );
  const allowBefore = plain.replace(
    "{ strict: true }",
    '{ allow: { radius: ["8px"] }, strict: true }'
  );
  assert.deepEqual(pageBuildProblems(allowAfter, []), []);
  assert.deepEqual(pageBuildProblems(allowBefore, []), []);
  const commented =
    '// lint: { strict: true }\nawait buildWorkerUi({ lint: false, root, scope: "x" });';
  assert.match(pageBuildProblems(commented, []).join(""), /less than/u);
  const elsewhere =
    'await buildWorkerUi({ lint: {}, root, scope: "x", other: { strict: true } });';
  assert.match(pageBuildProblems(elsewhere, []).join(""), /less than/u);
});

test("what a page draws in iii's PageMain scrolls: PageScroll directly inside it, or a class the page's sheet makes scroll", () => {
  const clipped = `
    <PageShell>
      <PageHeader title="Connections" />
      <PageMain>
        <Blocks><ul>{rows}</ul></Blocks>
      </PageMain>
    </PageShell>`;
  assert.equal(pageScrollProblems([clipped], []).length, 1);
  assert.equal(
    pageScrollProblems(["<PageMain><Summary /></PageMain>"], []).length,
    1,
    "a page on iii's own components too"
  );
  assert.deepEqual(
    pageScrollProblems(
      [
        clipped
          .replace("<Blocks>", "<PageScroll><Blocks>")
          .replace("</Blocks>", "</Blocks></PageScroll>"),
      ],
      []
    ),
    []
  );
  assert.deepEqual(
    pageScrollProblems(
      ['<PageMain className="aws-ui-main"><Content /></PageMain>'],
      ['[data-iii-ui="aws"] .aws-ui-main { min-height: 0; overflow: auto; }']
    ),
    []
  );
  // A class the sheet does not make scroll, or makes scroll only in a comment, is no scroller.
  assert.equal(
    pageScrollProblems(
      ['<PageMain className="aws-ui-main"><Content /></PageMain>'],
      [".aws-ui-main { min-height: 0; } /* .aws-ui-main { overflow: auto } */"]
    ).length,
    1
  );
  // PageScroll named only in a comment does not count.
  assert.equal(
    pageScrollProblems(
      ["<PageMain>{/* <PageScroll> */}<Rows /></PageMain>"],
      []
    ).length,
    1
  );
});

test("a page that keeps a read's last answer says when it is from an earlier visit", () => {
  const state =
    'import { query } from "iii-effect-ui";\nexport const rows = query(list, {});';
  const root = "<ConsolePage host={host}><Page /></ConsolePage>";
  assert.equal(lastDataProblems([state, root]).length, 1);
  assert.equal(
    lastDataProblems([state, root, "{/* <LastUpdate /> */}"]).length,
    1,
    "in a comment it says nothing"
  );
  for (const said of [
    "<LastUpdate onRetry={again} result={result} />",
    "const { kind } = useStanding(result);",
  ]) {
    assert.deepEqual(lastDataProblems([state, root, said]), []);
  }
  assert.deepEqual(
    lastDataProblems([
      state,
      "<ConsolePage host={host} remember={false}><Page /></ConsolePage>",
    ]),
    []
  );
  assert.deepEqual(
    lastDataProblems([
      state,
      "<ConsolePage onError={() => stop()} host={host} remember={false}>",
    ]),
    []
  );
  // A read of one's own keeps nothing unless it is given a name.
  const own = 'import { live } from "iii-effect-ui";\nlive(read, []';
  assert.deepEqual(lastDataProblems([`${own});`, root]), []);
  assert.equal(
    lastDataProblems([`${own}, { remember: "rows" });`, root]).length,
    1
  );
});

test("another worker's id is found in every script of the page and in what it loads once open, and a file without a source is named", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "worker-ui-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true });
  });
  mkdirSync(path.join(dir, "src"));
  mkdirSync(path.join(dir, "ui"));
  const write = (file: string, text: string) => {
    writeFileSync(path.join(dir, file), text);
  };
  write("src/contracts.ts", "export const none = [];");
  write(
    "src/index.ts",
    'consolePage(dist, own ? { script: "pool.js" } : { modules: ["page-body.js", "gone.js"] });'
  );
  write("ui/page.tsx", "export default () => undefined;");
  for (const [file, id] of [
    ["page-body", "connect::request"],
    ["pool", "gateway::status"],
    ["settings", "inbox::list"],
  ] as const) {
    write(
      `ui/${file}.tsx`,
      `export default (iii: { call: (id: string) => void }) => iii.call("${id}");`
    );
  }
  const problems = await uiProblems(dir);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0] ?? "", /there is no ui\/gone\.tsx/u);
  assert.match(
    problems[1] ?? "",
    /function ids \(connect::request, gateway::status, inbox::list\)/u
  );
});

const root = path.resolve(import.meta.dirname, "..");
for (const page of globSync("workers/*/ui/page.tsx", { cwd: root })) {
  const worker = page.split(path.sep)[1] ?? "";
  test(`the page check reads ${worker}'s page`, async () => {
    // A page that does not bundle passes the check unread, which is ui/build.mjs's to report.
    const { entries, unread } = pageEntries(path.join(root, "workers", worker));
    assert.deepEqual(unread, []);
    const bundles = await Promise.all(entries.map(pageBundle));
    assert.match(
      bundles.map(({ text }) => text).join("\n"),
      new RegExp(`["'\`]${worker}::[a-z]`, "u")
    );
    assert.deepEqual(
      bundles.flatMap(({ barrels }) => barrels),
      []
    );
  });
}
