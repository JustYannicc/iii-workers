import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { readSvg } from "../scripts/svg.ts";
import { SERVICES } from "../src/index.ts";
import { Paint } from "../src/paint.tsx";
import { ServiceLogo } from "../src/react.tsx";

const svg = (contents: string) =>
  readSvg(`<svg viewBox="0 0 24 24">${contents}</svg>`);
const base =
  '<linearGradient id="a"><stop offset="10%" stop-color="#abc" stop-opacity="0.5"/></linearGradient>';

test("local gradient paints and references resolve in either order", () => {
  const source = svg(
    `<path style="fill:url(#b)" d="M1 1Z"/><path fill="none" stroke="url(#a)" stroke-linecap="round" d="M2 2Z"/><radialGradient id="b" href="#a" gradientUnits="userSpaceOnUse" gradientTransform="scale(2)" spreadMethod="reflect"/>${base}`
  );
  assert.equal(source.paths[0]?.fill, "url(#b)");
  assert.equal(source.paths[1]?.stroke, "url(#a)");
  assert.equal(source.colours.get("b"), "AABBCC");
  assert.deepEqual(source.gradients[0], {
    id: "b",
    kind: "radialGradient",
    coordinates: {},
    parent: "a",
    gradientUnits: "userSpaceOnUse",
    gradientTransform: "scale(2)",
    spreadMethod: "reflect",
    stops: [],
  });
  assert.deepEqual(source.gradients[1]?.stops, [
    { hex: "AABBCC", offset: "10%", opacity: "0.5" },
  ]);
});

test("refuse remote, ambiguous and missing SVG references, even in unused definitions", () => {
  for (const extra of [
    '<radialGradient id="b" href="https://example.org/elsewhere#a"/>',
    '<linearGradient id="b" xlink:href="data:image/svg+xml,abc"/>',
    '<linearGradient id="b" href="#unknown"/>',
    '<linearGradient id="b" href="#a" xlink:href="#a"/>',
    '<linearGradient id="b" href="#c"/><radialGradient id="c" href="#b"/>',
    '<linearGradient id="b" href="#a" onload="run()"/>',
    '<linearGradient id="b"><stop stop-color="url(#a)"/></linearGradient>',
    '<linearGradient id="b"><stop offset="0" onclick="run()"/></linearGradient>',
    '<path d="M0 0Z" fill="url(https://example.org/a)"/>',
    '<path d="M0 0Z" stroke="url(data:image/svg+xml,abc)"/>',
    '<path d="M0 0Z" stroke="url(#missing)"/>',
    '<path d="M0 0Z" fill="url(#missing)"/>',
    '<path id="b" d="M0 0Z" fill="url(#b)"/>',
    '<path d="M0 0Z" style="fill:url(#a);stroke:url(https://example.org/a)"/>',
    '<path d="M0 0Z" style="fill:url(#missing)"/>',
    '<path id="a" d="M0 0Z"/>',
    base,
  ]) {
    assert.throws(() => svg(base + extra), /SVG/u, extra);
  }
});

const marks = [
  ["google", 16, 54, "#0FBC5C"],
  ["gmail", 2, 14, "#3186FF"],
  ["google-meet", 3, 6, "#FFB5E8"],
  ["google-calendar", 2, 4, "#A9A8FF"],
  ["google-sheets", 1, 2, "#78C9FF"],
  ["google-drive", 3, 7, "#A9A8FF"],
  ["google-slides", 3, 7, "#FFA8E3"],
  ["atlassian", 1, 2, "#0052CC"],
  ["trello", 1, 2, "#2684FF"],
  ["grafana", 1, 2, "#F05A28"],
  ["obsidian", 8, 17, "#FFFFFF"],
] as const;

test("two copies of every gradient mark keep their paints and links inside their own SVG", () => {
  const pairs = marks.flatMap((entry) => [entry, entry]);
  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      ...pairs.map(([service]) => createElement(ServiceLogo, { service }))
    )
  );
  const drawings = html.match(/<svg\b[^]*?<\/svg>/gu) ?? [];
  assert.equal(drawings.length, pairs.length);
  const pageIds = new Set<string>();
  for (const [index, [service, count, stops, colour]] of pairs.entries()) {
    const drawing = drawings[index];
    assert.ok(drawing !== undefined);
    assert.equal(
      drawing.match(/<(?:linear|radial)Gradient\b/gu)?.length,
      count,
      service
    );
    assert.equal(drawing.match(/<stop\b/gu)?.length, stops, service);
    assert.ok(drawing.includes(`stop-color="${colour}"`), service);
    const ids = new Set<string>();
    for (const match of drawing.matchAll(/ id="(?<id>[^"]+)"/gu)) {
      const id = match.groups?.id;
      assert.ok(id !== undefined);
      assert.ok(!pageIds.has(id), id);
      pageIds.add(id);
      ids.add(id);
    }
    const refs = new Set<string>();
    for (const match of drawing.matchAll(/(?:url\(#|href="#)(?<id>[^)"]+)/gu)) {
      const id = match.groups?.id;
      assert.ok(id !== undefined);
      assert.ok(ids.has(id), `${service} ${id}`);
      refs.add(id);
    }
    assert.deepEqual(refs, ids, service);
    if (service === "google") {
      assert.equal(drawing.match(/ href="#/gu)?.length, 8);
      assert.equal(drawing.match(/gradientTransform="matrix/gu)?.length, 7);
    }
  }
});

test("Google keeps its root clip while marks without overflow keep visible edges", () => {
  for (const [service, overflow] of [
    ["google", "hidden"],
    ["gmail", "visible"],
    ["cloudflare", "visible"],
  ] as const) {
    const html = renderToStaticMarkup(createElement(ServiceLogo, { service }));
    const root = html.slice(0, html.indexOf(">"));
    assert.ok(root.includes(`overflow="${overflow}"`), service);
  }
});

test("each bundled mark fits its full viewBox into the centre of a square", () => {
  for (const [service, entry] of Object.entries(SERVICES)) {
    if (!("icon" in entry)) {
      continue;
    }
    const html = renderToStaticMarkup(
      createElement(ServiceLogo, { service, size: 32 })
    );

    assert.match(html, /preserveAspectRatio="xMidYMid meet"/u, service);
    assert.match(html, /height="32"/u, service);
    assert.match(html, /width="32"/u, service);
    if (service === "cloudflare") {
      assert.match(html, /viewBox="0 0 256 116"/u);
    }
  }
});

test("solid paths can use a clip or a blur without gradients", () => {
  const ink = { path: "M0 0h2v2Z", hex: "FF0000" };
  for (const [drawing, tag, attribute] of [
    [
      { ...ink, clip: { path: ink.path, start: 0, count: 1 } },
      "clipPath",
      "clip-path",
    ],
    [{ ...ink, blur: 2 }, "filter", "filter"],
  ] as const) {
    const html = renderToStaticMarkup(
      createElement("svg", null, createElement(Paint, { drawing, tint: false }))
    );
    const id = / id="(?<id>[^"]+)"/u.exec(html)?.groups?.id;
    assert.ok(id !== undefined);
    assert.ok(html.includes(`<defs><${tag}`));
    assert.ok(html.includes(`${attribute}="url(#${id})"`));
  }
});
