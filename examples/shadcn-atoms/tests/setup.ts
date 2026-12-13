// A browser for the tests: jsdom's window as the globals React and Base UI expect. Vitest runs
// this first in each test file's process (`setupFiles`), so they are in place before either
// module loads.
import { JSDOM } from "jsdom";

const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
});

for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: Reflect.get(window, key),
    writable: true,
  });
}
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
