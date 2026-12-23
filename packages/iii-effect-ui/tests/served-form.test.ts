// The settings script as a worker serves it, run the way the console runs it: imported, its
// default export called, its form drawn. Only the modules the console shares are stood in for.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Host } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { Effect, Layer, Schema } from "effect";
import { constVoid } from "effect/Function";
import { call, defineSettings, testLayer } from "iii-effect";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ICONS } from "service-logos";
import { onTestFinished, test } from "vitest";

import { settingsContent } from "../../iii-effect/src/console-page.ts";
import { fakeConsole } from "../src/testing.ts";

const Script = Schema.Struct({
  default: Schema.declare(
    (value): value is (host: Host) => void => typeof value === "function"
  ),
});

const served = async (worker: string) => {
  const settings = defineSettings({
    description: "Test settings",
    schema: Schema.Struct({}),
  });
  const { content } = await Effect.runPromise(
    call(settingsContent(worker), { path: `${worker}/settings.js` }).pipe(
      Effect.provide(
        settings.layer.pipe(Layer.provideMerge(testLayer({ name: worker })))
      )
    )
  );
  return content;
};

/** Every name the form imports from the console's kit, each drawing its icon and its children. */
const kit = (content: string) => {
  const names = [
    ...content.matchAll(
      /import\{(?<names>[^}]*)\}from"@iii-dev\/console-ui"/gu
    ),
  ].flatMap((match) => match.groups?.names?.split(",") ?? []);
  return names
    .map((name) => name.trim().split(" as ")[0])
    .map(
      (name) =>
        `export const ${name} = ({ icon, children }) => createElement("div", null, icon, children);`
    )
    .join("\n");
};

for (const [worker, mark] of [
  ["todoist", ICONS.todoist],
  ["test-worker", ICONS["own-service"]],
] as const) {
  test(`the script ${worker} serves registers a form that draws its mark`, async () => {
    // Beside the package's modules, so the script finds the same React as this test.
    const dir = mkdtempSync(path.join(import.meta.dirname, "served-form-"));
    onTestFinished(() => {
      rmSync(dir, { recursive: true });
    });
    const content = await served(worker);
    writeFileSync(
      path.join(dir, "kit.js"),
      `import { createElement } from "react";\n${kit(content)}\n`
    );
    const file = path.join(dir, "settings.js");
    writeFileSync(
      file,
      content.replaceAll('"@iii-dev/console-ui"', '"./kit.js"')
    );
    const script = Schema.decodeUnknownSync(Script)(
      await import(pathToFileURL(file).href)
    );
    const forms: Parameters<Host["configForms"]["register"]>[] = [];
    script.default({
      components: {},
      configForms: {
        register: (...form) => {
          forms.push(form);
          return constVoid;
        },
      },
      functionCalls: { register: () => constVoid },
      iii: fakeConsole(() => ({})).iii,
      pages: { register: () => constVoid },
      path: `${worker}/settings.js`,
      uiClasses,
      useTheme: () => "light",
    });
    assert.deepEqual(
      forms.map(([id]) => id),
      [worker]
    );
    const [[, Form] = []] = forms;
    assert.ok(Form);
    const drawn = renderToStaticMarkup(
      createElement(Form, {
        id: worker,
        onChange: constVoid,
        schema: { properties: {} },
        value: {},
      })
    );
    assert.ok(drawn.includes(mark.path));
  });
}
