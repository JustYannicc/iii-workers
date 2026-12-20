import assert from "node:assert/strict";

import { test } from "vitest";

import { projectedSvg } from "../scripts/svg-structure.ts";
import { readSvg } from "../scripts/svg.ts";
import { iconData } from "../scripts/vendor.ts";

const svg = (contents: string) =>
  readSvg(`<svg viewBox="0 0 24 24">${contents}</svg>`, "sample.svg");

test("unsupported SVG features name the source and the offending element or attribute", () => {
  for (const [part, body] of [
    ["style", '<path d="M0 0Z" style="fill:red"/>'],
    [
      "style",
      '<linearGradient id="a"><stop style="stop-color:#ff0000"/></linearGradient>',
    ],
    ["transform", '<path transform="translate(5 5)" d="M0 0Z"/>'],
    ["transform", '<g transform="scale(2)"><path d="M0 0Z"/></g>'],
    ["fill-opacity", '<path d="M0 0Z" fill-opacity=".1"/>'],
    ["svg:circle", "<svg:circle/>"],
    ["transform", '<path transform={move()} d="M1 1Z"/>'],
    ["rect", '<rect width="10" height="10" fill="#f00"/>'],
    ["circle", '<circle cx="1" cy="1" r="1"/>'],
    ["clipPath", '<defs><clipPath id="a"><path d="M9 9Z"/></clipPath></defs>'],
    ["path", '<defs><path d="M9 9Z"/></defs>'],
    ["path", '<path d="M1 1Z"><path d="M9 9Z"/></path>'],
    ["stop", '<stop stop-color="#fff"/>'],
    ["unknown", '<linearGradient id="a" unknown="x"><stop/></linearGradient>'],
    ["unrecognised", '<path d="M0 0Z" unrecognised="red"/>'],
    ["custom", '<linearGradient id="a"><stop custom="x"/></linearGradient>'],
    ["fill", '<path d="M0 0Z" fill="&amp;#000"/>'],
    ["stroke", '<path d="M0 0Z" stroke="#fff" fill="#000"/>'],
    ["stroke-width", '<path d="M0 0Z" stroke-width="3"/>'],
    ["opacity", '<g opacity=".4"><path d="M0 0Z"/></g>'],
    ["fill-rule", '<path d="M0 0Z" fill-rule="unknown"/>'],
    ["x1", '<radialGradient id="a" x1="0"><stop/></radialGradient>'],
    ["svg", '<svg viewBox="0 0 2 2"><path d="M0 0Z"/></svg>'],
  ] as const) {
    assert.throws(
      () => svg(`${body}<path d="M0 0Z"/>`),
      (error: Error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /sample\.svg/u);
        assert.ok(error.message.includes(part), error.message);
        return true;
      },
      body
    );
  }
  assert.throws(
    () => readSvg('<svg viewBox="0 0 1 1" hidden="yes"/>', "hidden.svg"),
    /hidden\.svg.*hidden/u
  );
});

test("both SVG readers bound UTF-8 bytes before parsing", () => {
  const text = "é".repeat(32 * 1024 + 1);
  assert.throws(() => readSvg(text, "large.svg"), /large\.svg.*65536/u);
  assert.throws(() => iconData(text, "large.svg"), /large\.svg.*65536/u);
});

test("a changed blob cannot reuse a mark's hand-converted geometry", () => {
  const file = { file: "google-meet.svg", blob: "0".repeat(40) };
  assert.throws(
    () => projectedSvg("googlemeet", file, "<circle/>"),
    /google-meet\.svg.*projection/u
  );
});

test("the SVG reader bounds nested groups", () => {
  assert.throws(
    () => svg(`${"<g>".repeat(33)}<path d="M0 0Z"/>${"</g>".repeat(33)}`),
    /sample\.svg.*nesting/u
  );
});
