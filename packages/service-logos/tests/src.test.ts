import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { ServiceLogo } from "../src/react.tsx";

// No DOM or image loader. A regressed scheme check fails at the markup itself.
const markup = (src: string) =>
  renderToStaticMarkup(createElement(ServiceLogo, { service: "luma", src }));

test("only base64 PNG data URLs replace the letters", () => {
  for (const src of [
    ...["http", "https", "file", "javascript", "blob"].map(
      (scheme) => `${scheme}://example.org/logo.png`
    ),
    "data:image/svg+xml;base64,AQID",
    "data:image/jpeg;base64,AQID",
    "data:image/png,raw",
    "data:image/png;base64,",
    "data:image/png;base64,https://example.org",
  ]) {
    const html = markup(src);
    assert.doesNotMatch(html, /<img\b|<link\b/u, src);
    assert.match(html, />LU<\/text>/u, src);
  }
});

test("the PNG data URL limit includes the header", () => {
  const prefix = "data:image/png;base64,";
  const within = prefix + "A".repeat(128 * 1024 - prefix.length - 2);
  assert.match(markup(within), /<img\b/u);
  assert.doesNotMatch(markup(`${within}AAAA`), /<img\b|<link\b/u);
});
