import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import {
  foreignIds,
  pageBuildProblems,
  pageScrollProblems,
  pageScrollProblemsIn,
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

const mainImport = 'import { PageMain } from "@iii-dev/console-ui";';
const scrollImport = 'import { PageScroll } from "iii-effect-ui/react";';
const imports = `${mainImport}\n${scrollImport}\n`;
const scroll = "<PageScroll><Rows /></PageScroll>";
const pane = `<PageMain>${scroll}</PageMain>`;

test("PageMain accepts one literal PageScroll with whitespace around it", () => {
  assert.deepEqual(
    pageScrollProblems([
      `${imports}<PageMain onClick={() => x}>\n  <PageScroll>{ok ? <Rows /> : null}</PageScroll>\n</PageMain>`,
      'const example = "<PageMain><Rows /></PageMain>"; // <PageScroll />',
    ]),
    []
  );
});

const refusal = [
  `page.tsx: Use exactly one <PageMain><PageScroll>…</PageScroll></PageMain> with only whitespace beside PageScroll. Omit spread props and the children, className and style attributes on both tags. Import both by name in this file.\n${mainImport}\n${scrollImport}`,
];

test.each([
  ["bare content", "<PageMain><Rows /></PageMain>"],
  ["empty pane", "<PageMain />"],
  ["text", "<PageMain>Rows</PageMain>"],
  ["div wrapper", `<PageMain><div>${scroll}</div></PageMain>`],
  ["no pane", "<main><Rows /></main>"],
  ["two valid panes", `<>${pane}${pane}</>`],
  ["non-breaking space", `<PageMain>&nbsp;${scroll}</PageMain>`],
  ["numeric non-breaking space", `<PageMain>${scroll}&#160;</PageMain>`],
  ["component", `const Body = () => ${scroll}; <PageMain><Body /></PageMain>`],
  ["constant", `const body = ${scroll}; <PageMain>{body}</PageMain>`],
  ["conditional", `<PageMain>{ok ? ${scroll} : ${scroll}}</PageMain>`],
  ["logical", `<PageMain>{ok && ${scroll}}</PageMain>`],
  ["fragment", `<PageMain><>${scroll}</></PageMain>`],
  ["comment", `<PageMain>{/* note */}${scroll}</PageMain>`],
  ["first sibling", `<PageMain><Header />${scroll}</PageMain>`],
  ["second sibling", `<PageMain>${scroll}<Rows /></PageMain>`],
  ["second pane", `<>${pane}<PageMain><Rows /></PageMain></>`],
  ["children prop", `<PageMain children={${scroll}} />`],
  [
    "scroll children prop",
    "<PageMain><PageScroll children={<Rows />} /></PageMain>",
  ],
  ["spread", `<PageMain {...props}>${scroll}</PageMain>`],
  ["scroll spread", "<PageMain><PageScroll {...props} /></PageMain>"],
  ["pane class", `<PageMain className="plain">${scroll}</PageMain>`],
  ["class", '<PageMain className="scroll"><Rows /></PageMain>'],
  ["inline style", '<PageMain><div style={{overflowY:"auto"}} /></PageMain>'],
  ["pane style", `<PageMain style={{overflow:"auto"}}>${scroll}</PageMain>`],
  ["scroll class", '<PageMain><PageScroll className="rows" /></PageMain>'],
  ["member", "<PageMain.Wrapper><Rows /></PageMain.Wrapper>"],
  ["local alias", "const Pane = PageMain; <Pane><Rows /></Pane>"],
  ["type assertion", "const Pane = PageMain as FC; <Pane />"],
  ["satisfies", "const Pane = PageMain satisfies FC; <Pane />"],
  ["shadow", `function Page(PageScroll) { return ${pane} }`],
])("PageMain rejects %s", (_case, jsx) => {
  assert.deepEqual(pageScrollProblems([imports + jsx]), refusal);
});

test.each([
  ["missing imports", pane],
  ["different files", pane, imports],
  [
    "aliased pane",
    'import { PageMain as Main } from "@iii-dev/console-ui"; <Main />',
  ],
  [
    "aliased scroller",
    'import { PageScroll as Body } from "iii-effect-ui/react";',
  ],
  [
    "wrong pane module",
    `import { PageMain } from "./barrel";${scrollImport}${pane}`,
  ],
  [
    "wrong scroller module",
    `import { PageScroll } from "./barrel";${mainImport}${pane}`,
  ],
  [
    "renamed scroller",
    'export { PageScroll as Body } from "iii-effect-ui/react";',
  ],
  ["re-export", 'export { PageMain as Pane } from "@iii-dev/console-ui";'],
  ["quoted pane", 'export { "PageMain" as Pane } from "@iii-dev/console-ui";'],
  [
    "quoted scroller",
    'export { "PageScroll" as Body } from "iii-effect-ui/react";',
  ],
  ["namespace re-export", 'export * as UI from "@iii-dev/console-ui";'],
  ["star re-export", 'export * from "iii-effect-ui/react";'],
  ["namespace", 'import * as UI from "@iii-dev/console-ui"; <UI.PageMain />'],
  ["default", 'import PageMain from "@iii-dev/console-ui";'],
  ["type only", 'import type { PageScroll } from "iii-effect-ui/react";'],
  [
    "renamed export",
    'import { Layout as PageMain } from "@iii-dev/console-ui";',
  ],
])("the convention rejects %s", (_case, ...scripts) => {
  assert.deepEqual(pageScrollProblems(scripts), refusal);
});

test("component types, object keys and interface fields do not name JSX elements", () => {
  const declarations = `
    type Props = React.ComponentProps<typeof PageMain>;
    const names = {PageScroll: "body", PageMain: "main"};
    interface Report { PageScroll: string; PageMain: number }
  `;
  assert.deepEqual(pageScrollProblems([imports + declarations + pane]), []);
  assert.deepEqual(pageScrollProblems([imports + pane, declarations]), []);
});

test("an 8,000-level JSX tree fails closed when it exhausts the parser stack", () => {
  const nested = `${"<b>".repeat(8000)}rows${"</b>".repeat(8000)}`;
  assert.match(
    pageScrollProblems([
      `${imports}<PageMain><PageScroll>${nested}</PageScroll></PageMain>`,
    ]).join(""),
    /does not parse|stack/u
  );
});

test("unreadable files report the parser error", () => {
  assert.match(
    pageScrollProblems(["const broken = <"]).join(""),
    /does not parse/u
  );
});

test("large pages never expand a component's repeated ternary branches", () => {
  const components = Array.from(
    { length: 1000 },
    (_, i) => `const B${i + 1} = () => ok ? <B${i} /> : <B${i} />;`
  ).join("\n");
  const source = `${imports}const B0 = () => ${scroll};\n${components}`;
  assert.deepEqual(
    pageScrollProblems([`${source}<PageMain><B1000 /></PageMain>`]),
    refusal
  );
  const rows = "<Rows />".repeat(5000);
  assert.deepEqual(
    pageScrollProblems([
      `${source}<PageMain><PageScroll>${rows}</PageScroll></PageMain>`,
    ]),
    []
  );
});

const workers = path.resolve(import.meta.dirname, "../workers");
for (const worker of readdirSync(workers)) {
  const ui = path.join(workers, worker, "ui");
  if (existsSync(ui)) {
    test(`${worker} follows the PageMain convention`, () => {
      assert.deepEqual(pageScrollProblemsIn(ui), []);
    });
  }
}
