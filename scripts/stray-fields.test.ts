// A target of observe(…) that refuses the engine's own fields is found, and an input that cannot be held.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import { isCalledByStock } from "./stock-workers.ts";
import {
  listedProblems,
  readListed,
  strayFieldProblems,
} from "./stray-fields.ts";

const about = {
  description: "x",
  input: Schema.Struct({ input: Schema.Struct({ id: Schema.String }) }),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
} as const;
const onAdded = defineFunction({ ...about, id: "shop::on-added" });

const file = (text: string) => [{ path: "src/index.ts", text }];
const IMPORTS = `import { observe } from "iii-effect"; import { onAdded } from "./contracts.ts";`;

for (const [what, text] of [
  ["by its name", `${IMPORTS} observe({ function_id: "a::on-b" }, onAdded);`],
  [
    "by another name",
    `import { observe as watch } from "iii-effect"; import { onAdded as target } from "./contracts.ts"; const go = () => watch(source, target, { id: "x" });`,
  ],
  ["by its id", `${IMPORTS} observe("a::on-b", "shop::on-added");`],
  ["by the id of its contract", `${IMPORTS} observe("a::on-b", onAdded.id);`],
] as const) {
  test(`a target of observe(…) says takesMore: named ${what}`, () => {
    const [problem, ...more] = strayFieldProblems(
      [{ exported: "onAdded", spec: onAdded }],
      file(text)
    );
    assert.match(
      problem ?? "",
      /^src\/index\.ts:1: the target of observe\(…\), shop::on-added, refuses a field/u
    );
    assert.deepEqual(more, []);
  });
}

/** What the rule says of source alone, with no contract exported. */
const saysOf = (...files: readonly (readonly [path: string, text: string])[]) =>
  strayFieldProblems(
    [],
    files.map(([path, text]) => ({ path, text }))
  );
const OBSERVE = `import { observe, defineFunction } from "iii-effect";`;

test("a contract no contracts.ts exports is followed: made here, by a function, or in a list", () => {
  const made = `defineFunction({ id: name, input, output })`;
  for (const files of [
    [["src/a.ts", `${OBSERVE} const one = ${made}; observe(x, one);`]],
    [
      ["src/make.ts", `export const onLog = (name) => ${made};`],
      [
        "src/a.ts",
        `${OBSERVE} import { onLog } from "./make.ts"; const go = () => { const target = onLog("x::on-log"); return observe(x, target); };`,
      ],
    ],
    [
      [
        "src/pages.ts",
        `const start = ${made}; export const PAGES = [{ page: start, path: "/" }];`,
      ],
      [
        "src/a.ts",
        `${OBSERVE} import { PAGES } from "./pages.ts"; for (const { page, path } of PAGES) { observe(route(path), page); }`,
      ],
    ],
  ] as const) {
    const [problem, ...more] = saysOf(...files);
    assert.match(
      problem ?? "",
      /^src\/a\.ts:1: the target of observe\(…\) refuses a field/u
    );
    assert.deepEqual(more, []);
    const open = files.map(
      ([path, text]) =>
        [path, text.replaceAll("id: name", `id: name, takesMore: "x"`)] as const
    );
    assert.deepEqual(saysOf(...open), []);
  }
});

test("a target that cannot be followed is named, and another observe is none of it", () => {
  const [problem, ...more] = saysOf([
    "src/a.ts",
    `${OBSERVE}\nexport const watch = (target) => observe(x, target);`,
  ]);
  assert.match(problem ?? "", /^src\/a\.ts:2: .* cannot be followed/u);
  assert.deepEqual(more, []);
  const [circle] = saysOf([
    "src/a.ts",
    `${OBSERVE} const f = (a) => { const b = a; return b; }; const g = (b) => { const a = b; observe(x, a); };`,
  ]);
  assert.match(circle ?? "", /cannot be followed/u);
  const other = `import { observe } from "./own.ts"; observe(x, y); new ResizeObserver(f).observe(x, y);`;
  assert.deepEqual(saysOf(["src/a.ts", other]), []);
});

test("the whole module and the worker service observe as well", () => {
  for (const [head, observes] of [
    [`import * as iii from "iii-effect";`, "iii.observe"],
    [
      `import { IIIWorker, defineFunction } from "iii-effect";`,
      "worker.observe",
    ],
  ]) {
    const body = `const one = defineFunction({ id: name, input }); const go = function* () { const worker = yield* IIIWorker; ${observes}(x, one); };`;
    const [problem] = saysOf(["src/a.ts", `${head} ${body}`]);
    assert.match(problem ?? "", /the target of observe\(…\) refuses a field/u);
  }
});

test("a private target is named: the engine refuses one", () => {
  const text = `${OBSERVE} const one = defineFunction({ id: "a::b", private: true }); observe(x, one);`;
  assert.match(
    saysOf(["src/a.ts", text])[0] ?? "",
    /the target of observe\(…\), a::b, is private/u
  );
  const spec = defineFunction({
    ...about,
    id: "shop::on-added",
    private: true,
  });
  const [problem] = strayFieldProblems(
    [{ exported: "onAdded", spec }],
    file(`${IMPORTS} observe("a::on-b", onAdded);`)
  );
  assert.match(problem ?? "", /shop::on-added, is private/u);
});

test("what says takesMore stands in the list as it is written, and the list holds nothing else", () => {
  const sources = file(
    `const a = defineFunction({ id: "a::b", takesMore: "The engine." }); const b = defineFunction({ id: NAME, takesMore: WHY }); const c = defineFunction({ id: "a::d" });`
  );
  const listed = [
    { file: "src/index.ts", id: "a::b", why: "The engine." },
    { file: "src/index.ts", id: "NAME", why: "WHY" },
  ];
  assert.deepEqual(listedProblems(listed, sources), []);
  const [missing, ...more] = listedProblems(listed.slice(1), sources);
  assert.match(
    missing ?? "",
    /a::b says takesMore.*\{"file":"src\/index\.ts"/u
  );
  assert.deepEqual(more, []);
  const [other, gone] = listedProblems(
    [{ file: "src/index.ts", id: "a::b", why: "Another." }, ...listed.slice(1)],
    sources
  );
  assert.match(other ?? "", /a::b says takesMore/u);
  assert.match(gone ?? "", /lists a::b in src\/index\.ts, which does not/u);
  assert.equal(readListed(`[{ "id": "a::b" }]`)._tag, "None");
});

test("what iii's own workers call says so too", () => {
  assert.deepEqual(
    [
      "auth::get_token",
      "provider::edge::speak",
      "onepassword::secrets::put",
      "reader::web::fetch",
      "provider::sherpa::models::install",
      "shop::secrets::rotate",
    ].filter(isCalledByStock),
    [
      "auth::get_token",
      "provider::edge::speak",
      "onepassword::secrets::put",
      "reader::web::fetch",
    ]
  );
  const spec = defineFunction({ ...about, id: "provider::shop::speak" });
  const [problem] = strayFieldProblems([{ exported: "speak", spec }], []);
  assert.match(
    problem ?? "",
    /^provider::shop::speak is called by a worker of/u
  );
});

test("one that says it, a read, and a function nothing observes with are fine", () => {
  const text = `${IMPORTS} observe("a::on-b", onAdded); // observe("a::on-b", other)`;
  const { onBehalf: _mark, ...read } = about;
  const fine = [
    {
      exported: "onAdded",
      spec: defineFunction({
        ...about,
        id: "shop::on-added",
        takesMore: "The engine adds its own fields to what an observer gets.",
      }),
    },
    {
      exported: "onAdded",
      spec: defineFunction({ ...read, id: "shop::look", readOnly: true }),
    },
    { exported: "other", spec: defineFunction({ ...about, id: "shop::add" }) },
  ];
  assert.deepEqual(strayFieldProblems(fine, file(text)), []);
});

test("an input nothing can tell a dropped field of is named, with what to do", () => {
  const spec = defineFunction({
    ...about,
    id: "shop::unclear",
    input: Schema.Struct({
      what: Schema.Union([
        Schema.Struct({}),
        Schema.Struct({ id: Schema.String }),
      ]),
    }),
  });
  const [problem] = strayFieldProblems([{ exported: "unclear", spec }], []);
  assert.match(
    problem ?? "",
    /shop::unclear: .*nothing tells which fields.*Fix: /u
  );
});
