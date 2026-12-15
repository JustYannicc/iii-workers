// scopeCss puts every rule of a sheet under one page, in the form iii's own check accepts.
import assert from "node:assert/strict";

import { assertScoped } from "@iii-dev/console-ui/build-worker-ui";
import { test } from "vitest";

import {
  commasEscaped,
  declaredIn,
  kitVariablesOutside,
  scopeCss,
} from "../src/scope.ts";

const sheet = `
@layer properties;
:root { --background: var(--color-bg); }
html, body { color: red; }
.flex { display: flex; }
.a, .b:hover > .c { color: var(--x, blue); }
.dark\\:bg-x:where(.dark, .dark *, [data-theme=dark] *) { background: red; }
@media (width >= 40rem) { .sm\\:grid { display: grid; } }
@container card (width >= 20rem) { .x { gap: 1px; } }
.parent { & .child { color: green; } }
.spin { animation: spin 1s linear infinite; }
.enter { animation-name: enter, other; }
@keyframes spin { from { rotate: 0deg; } to { rotate: 360deg; } }
@keyframes enter { 0% { opacity: 0; } }
@layer properties { @supports (-moz-orient: inline) { *, ::before { --tw-x: 0; } } }
@property --tw-x { syntax: "*"; inherits: false; }
@layer base { *, ::before { border-color: var(--border); } }
:host(.dark) { color: blue; }
@page { margin: 1cm; }
@counter-style thumbs { system: cyclic; symbols: "a"; }
@-webkit-keyframes wobble { from { opacity: 0; } }
`;

test("every selector starts with the page's scope, and :root, html and body are the scope", () => {
  const css = scopeCss(sheet, "greeter");
  assertScoped(css, { scope: "greeter" });
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\]\{--background:var\(--color-bg\)\}/u
  );
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\],\[data-iii-ui=greeter\] \[data-console-blocks\]\{color:red\}/u
  );
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\] \.a,\[data-iii-ui=greeter\] \[data-console-blocks\] \.b:hover>\.c\{color:var\(--x,blue\)\}/u
  );
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\] \.parent \.child\{/u
  );
  assert.match(
    css,
    /@media \(width>=40rem\)\{\[data-iii-ui=greeter\] \[data-console-blocks\] \.sm\\:grid/u
  );
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\] \.dark\\:bg-x:where\(\.dark,\.dark \*/u
  );
});

test("keyframes take the page's prefix, and the animations that name them follow", () => {
  const css = scopeCss(sheet, "greeter");
  assert.match(css, /@keyframes greeter-blocks-spin\{/u);
  assert.match(css, /@keyframes greeter-blocks-enter\{/u);
  assert.match(css, /animation:1s linear infinite greeter-blocks-spin/u);
  assert.match(css, /animation-name:greeter-blocks-enter,other/u);
  assert.doesNotMatch(css, /@keyframes spin/u);
});

test("Tailwind's layer order and its properties layer's * fallback go; another layer stays, scoped", () => {
  const css = scopeCss(sheet, "greeter");
  assert.doesNotMatch(css, /@layer properties/u);
  assert.doesNotMatch(css, /@layer [\w, ]+;/u);
  assert.match(
    css,
    /@layer base\{\[data-iii-ui=greeter\] \[data-console-blocks\] \*,\[data-iii-ui=greeter\] \[data-console-blocks\] ::?before\{border-color:var\(--border\)\}\}/u
  );
  assert.doesNotMatch(css, /--tw-x:0/u);
  assert.match(css, /@property --tw-x/u);
});

test("a scope that is not a worker's name is refused", () => {
  assert.throws(() => scopeCss(".a{}", 'x"] *, [y'), /not a worker's name/u);
});

test("a class name's escaped comma is written so iii's check reads one selector", () => {
  const css = commasEscaped(
    scopeCss(
      String.raw`.has-x\:\[a\,b\]\:mt-px:has(>.y)>[role=radio] { margin-top: 1px; }`,
      "greeter"
    )
  );
  assertScoped(css, { scope: "greeter" });
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\] \.has-x\\:\\\[a\\2c b\\\]/u
  );
});

test("a shadow host's selector gets the scope in front, and at-rules that are the document's go", () => {
  const css = scopeCss(sheet, "greeter");
  assert.doesNotMatch(css, /@counter-style/u);
  assert.doesNotMatch(css, /webkit-keyframes|wobble/u);
  assert.match(
    css,
    /\[data-iii-ui=greeter\] \[data-console-blocks\] :host\(\.dark\)\{color:(?:#00f|blue)\}/u
  );
  assert.doesNotMatch(css, /@page/u);
});

test("only an escaped comma is rewritten, never a list's comma after an escaped backslash", () => {
  assert.equal(commasEscaped(String.raw`.a\,b{}`), String.raw`.a\2c b{}`);
  assert.equal(commasEscaped(String.raw`.a\\,.b{}`), String.raw`.a\\,.b{}`);
  assert.equal(commasEscaped(String.raw`.a\\\,b{}`), String.raw`.a\\\2c b{}`);
  assert.equal(
    commasEscaped(String.raw`.a\,b,.c\,d{}`),
    String.raw`.a\2c b,.c\2c d{}`
  );
});

test("a rule outside Blocks that names a variable only the kit declares is found", () => {
  const kit = scopeCss(":root { --color-card: var(--card); }", "x");
  const kitOnly = declaredIn(kit);
  assert.deepEqual([...kitOnly], ["--color-card"]);
  const page = `${kit}
[data-iii-ui=x] .outside { background: var(--color-card); }
[data-iii-ui=x] [data-console-blocks] .inside { background: var(--color-card); }
[data-iii-ui=x] .token { background: var(--color-paper-2); }
@keyframes x-pulse { from { color: var(--color-card); } }`;
  assert.deepEqual(kitVariablesOutside(page, kitOnly), [
    "[data-iii-ui=x] .outside { background: var(--color-card) }",
  ]);
  // The mark anywhere but right after the scope is not within Blocks.
  const dodges = [
    '[data-iii-ui="x"] :not([data-console-blocks]) .a',
    "[data-iii-ui=x] [data-console-blocks] + .a",
    "[data-iii-ui=x] .a:has([data-console-blocks])",
  ].map((selector) => `${selector} { color: var(--color-card); }`);
  for (const rule of dodges) {
    assert.equal(kitVariablesOutside(rule, kitOnly).length, 1, rule);
  }
  assert.deepEqual(
    kitVariablesOutside(
      '[data-iii-ui="x"] [data-console-blocks] > .a { color: var(--color-card); }',
      kitOnly
    ),
    []
  );
});
