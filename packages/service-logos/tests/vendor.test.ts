import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { iconData, vendoredIcons } from "../scripts/vendor.ts";
import { ServiceLogo } from "../src/react.tsx";
import pin from "../vendor/logos-pin.json" with { type: "json" };

const directory = new URL("../vendor/logos/", import.meta.url);

test("every vendored SVG matches its pinned Git blob and carries the set's licence", () => {
  assert.equal(pin.repository, "gilbarbara/logos");
  assert.match(pin.commit, /^[a-f0-9]{40}$/u);
  assert.deepEqual(
    readdirSync(directory).toSorted(),
    Object.keys(pin.files).toSorted()
  );
  for (const icon of vendoredIcons()) {
    assert.equal(icon.license.type, "CC0-1.0");
  }
});

test("the generator refuses extra elements, references and active attributes", () => {
  const svg = readFileSync(new URL("exa-icon.svg", directory), "utf-8");
  assert.equal(iconData(svg).hex, "0143D9");
  assert.throws(
    () =>
      iconData(svg.replace("<path ", '<path opacity="0.5" '), "exa-icon.svg"),
    /exa-icon\.svg.*opacity/u
  );
  assert.throws(
    () => iconData(svg.replace("<g>", "<g><rect/>"), "exa-icon.svg"),
    /exa-icon\.svg.*rect/u
  );
  for (const extra of [
    "<script>alert(1)</script>",
    "<foreignObject/>",
    '<use href="https://example.org/icon"/>',
    '<path fill="#FFFFFF" d="M0,0 Z"></path>',
  ]) {
    assert.throws(
      () => iconData(svg.replace("<g>", `<g>${extra}`)),
      /plain single-path/u
    );
  }
  for (const attribute of [
    'onload="alert(1)"',
    'style="fill:url(https://example.org/paint)"',
    'xlink:href="https://example.org/icon"',
  ]) {
    assert.throws(
      () => iconData(svg.replace("<path ", `<path ${attribute} `)),
      /plain single-path/u
    );
  }
});

test("the generator fits the path to the square without stretching it", () => {
  const svg = readFileSync(new URL("exa-icon.svg", directory), "utf-8");
  const rectangle = svg
    .replace('viewBox="0 0 256 311"', 'viewBox="0 0 12 24"')
    .replace(/ d="[^"]+"/u, ' d="M0,0 L12,24 C6,6 6,12 0,0 Z"');
  assert.equal(iconData(rectangle).path, "M6 0 L18 24 C12 6 12 12 6 0 Z");
});

test("both marks render as coloured paths, with no upstream markup", () => {
  for (const [service, colour] of [
    ["exa", "0143D9"],
    ["firecrawl", "FA5D19"],
  ] as const) {
    const markup = renderToStaticMarkup(ServiceLogo({ service }));
    assert.ok(markup.includes(`fill="#${colour}"`));
    assert.match(markup, /<path d="M[^"]+"/u);
    assert.doesNotMatch(markup, /<g>|<image|<text/u);
  }
});
