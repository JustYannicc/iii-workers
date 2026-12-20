// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { ServiceLogo } from "../src/react.tsx";
import type { ServiceLogoProps } from "../src/react.tsx";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const tile = () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  return (props: ServiceLogoProps) => {
    act(() => {
      root.render(createElement(ServiceLogo, props));
    });
    const element = container.firstElementChild;
    assert.ok(element);
    return element;
  };
};

test("a bundled mark wins even for a more specific id with a PNG", () => {
  const draw = tile();
  const logo = draw({ service: "exa-search", src: PNG });
  assert.ok(logo.querySelector("path"));
  assert.equal(logo.querySelector("img"), null);
});

test("the PNG fills the tile, keeps its name and falls back to its letters on error", () => {
  const draw = tile();
  const props = { name: "Acme Mail", service: "unknown", size: 32 };
  const logo = draw({ ...props, src: PNG });
  assert.equal(logo.getAttribute("role"), "img");
  assert.equal(logo.getAttribute("aria-label"), "Acme Mail");
  const image = logo.querySelector("img");
  assert.ok(image);
  assert.equal(image.getAttribute("alt"), "");
  assert.equal(image.getAttribute("src"), PNG);
  assert.equal(image.width, 32);
  assert.equal(image.height, 32);

  const container = logo.parentElement;
  assert.ok(container);
  act(() => {
    image.dispatchEvent(new Event("error"));
  });
  const fallback = container.firstElementChild;
  assert.ok(fallback);
  assert.equal(fallback.querySelector("img"), null);
  assert.equal(fallback.querySelector("text")?.textContent, "AM");
  assert.equal(fallback.querySelector("title")?.textContent, "Acme Mail");

  const next = draw({
    ...props,
    decorative: true,
    src: "data:image/png;base64,AQID",
  });
  assert.ok(next.querySelector("img"));
  assert.equal(next.getAttribute("aria-hidden"), "true");
  assert.equal(next.hasAttribute("aria-label"), false);
});

test("only base64 PNG data URLs replace the letters", () => {
  const draw = tile();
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
    const logo = draw({ service: "luma", src });
    assert.equal(logo.querySelector("img"), null, src);
    assert.equal(logo.querySelector("text")?.textContent, "LU", src);
  }
});
