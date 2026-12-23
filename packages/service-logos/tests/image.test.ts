// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { onTestFinished, test } from "vitest";

import { ICONS } from "../src/icons.ts";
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

test("the PNG fills the tile, keeps its name and falls back to the plug on error", () => {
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
  assert.equal(
    fallback.querySelector("path")?.getAttribute("d"),
    ICONS["own-service"].path
  );
  assert.equal(fallback.querySelector("title")?.textContent, "Acme Mail");

  const next = draw({
    ...props,
    decorative: true,
    src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
  });
  assert.ok(next.querySelector("img"));
  assert.equal(next.getAttribute("aria-hidden"), "true");
  assert.equal(next.hasAttribute("aria-label"), false);
});

test.each([0, 1])(
  "hydration checks a completed PNG of natural width %i without another event",
  (width) => {
    const element = createElement(ServiceLogo, { service: "luma", src: PNG });
    const container = document.createElement("div");
    container.innerHTML = renderToString(element);
    const image = container.querySelector("img");
    assert.ok(image);
    Object.defineProperties(image, {
      complete: { value: true },
      naturalWidth: { value: width },
    });
    act(() => {
      const root = hydrateRoot(container, element);
      onTestFinished(() => {
        act(() => {
          root.unmount();
        });
      });
    });
    if (width === 0) {
      assert.ok(container.querySelector("img") === null);
      assert.ok(container.querySelector("path"));
      assert.equal(container.querySelector("title")?.textContent, "Luma");
    } else {
      assert.ok(container.querySelector("img") === image);
    }
  }
);

test("a mounted mark follows both console theme selectors and returns to light", async () => {
  const draw = tile();
  const logo = draw({ service: "vercel", src: PNG });
  const parent = logo.parentElement;
  assert.ok(parent);
  const fill = () => logo.querySelector("path")?.getAttribute("fill");
  assert.equal(fill(), "#000000");
  const changeTheme = async (change: () => void) => {
    await act(async () => {
      // Wait for the same attribute change the component observes.
      const changed = Promise.withResolvers<MutationRecord[]>();
      const observer = new MutationObserver((records) => {
        observer.disconnect();
        changed.resolve(records);
      });
      observer.observe(parent, { attributes: true });
      change();
      await changed.promise;
    });
  };
  await changeTheme(() => {
    parent.classList.add("dark");
  });
  assert.equal(fill(), "#FFFFFF");
  await changeTheme(() => {
    parent.classList.remove("dark");
  });
  assert.equal(fill(), "#000000");
  await changeTheme(() => {
    parent.dataset.theme = "dark";
  });
  assert.equal(fill(), "#FFFFFF");
  await changeTheme(() => {
    parent.dataset.theme = "light";
  });
  assert.equal(fill(), "#000000");
  assert.equal(logo.querySelector("title")?.textContent, "Vercel");
});

test("dark tiles keep Firecrawl orange and switch the black marks to white", () => {
  for (const service of [
    "firecrawl",
    "aws",
    "onepassword",
    "posthog",
    "vercel",
    "patreon",
    "planetscale",
    "messages-bridges-twitter",
  ]) {
    const draw = tile();
    const container = draw({ service: "anki" }).parentElement;
    assert.ok(container);
    container.classList.add("dark");
    const logo = draw({ service });
    assert.equal(
      logo.querySelector("path")?.getAttribute("fill"),
      service === "firecrawl" ? "#FA5D19" : "#FFFFFF",
      service
    );
  }
});
