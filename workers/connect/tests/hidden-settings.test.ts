import assert from "node:assert/strict";

import { test } from "vitest";

import { hiddenSettings } from "../src/hidden-settings.ts";

const entry = (worker: string) => ({
  id: `default-${worker}`,
  metadata: { ui_form: worker },
});
const script = (path: string) => ({ kind: "script", path });

test("a declared family with no form is absent even though its entry is listed", () => {
  const list = {
    configurations: ["greeter", "http", "state", "secrets", "mcp-client"].map(
      entry
    ),
  };
  const manifest = {
    assets: [
      script("console/config-form.js"),
      script("state/page.js"),
      script("greeter/settings.js"),
      script("mcp-client/page.js"),
      { kind: "style", path: "secrets/styles.css" },
    ],
  };
  assert.deepEqual(hiddenSettings(list, manifest), [
    { worker: "secrets", form: "missing" },
    { worker: "mcp-client", form: "not_confirmed" },
  ]);
});

test("an unavailable manifest proves nothing, and a disabled script cannot supply a form", () => {
  const list = { configurations: [entry("greeter")] };
  const assets = [script("greeter/settings.js")];
  assert.deepEqual(hiddenSettings(list, null), [
    { worker: "greeter", form: "not_confirmed" },
  ]);
  const missing = [{ worker: "greeter", form: "missing" }];
  assert.deepEqual(hiddenSettings(list, { disabled: true, assets }), missing);
  assert.deepEqual(
    hiddenSettings(list, {
      assets,
      workers: [{ worker: "greeter", enabled: false }],
    }),
    missing
  );
});

test("match an exact id or a family, skip ADE internals and report each gap once", () => {
  const list = {
    configurations: [
      { id: "coder" },
      { id: "shell-ui" },
      { id: "standalone", metadata: null },
      { id: "custom", metadata: { ui_form: "family" } },
      { id: "one", metadata: { ui_form: " other " } },
      { id: "two", metadata: { ui_form: "other" } },
    ],
  };
  assert.deepEqual(
    hiddenSettings(list, {
      assets: [script("custom/settings.js"), script("standalone/settings.js")],
    }),
    [{ worker: "other", form: "missing" }]
  );
});
