// The settings script as a worker serves it, run the way the console runs it: imported, its
// default export called, its form drawn. Only the modules the console shares are stood in for.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { ConfigFormProps, Host } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { Effect, Layer, Schema } from "effect";
import { constVoid } from "effect/Function";
import { call, defineSettings, SecretRef, testLayer } from "iii-effect";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ICONS } from "service-logos";
import { onTestFinished, test } from "vitest";

import { settingsContent } from "../../iii-effect/src/console-page.ts";
import { settingsFormat } from "../../iii-effect/src/settings-entry.ts";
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

/** Every name the form imports from the console's kit, each drawing its icon, its words and its children. */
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
        `export const ${name} = ({ icon, label, description, meta, control, children }) => createElement("div", null, icon, label, description, meta, control, children);`
    )
    .join("\n");
};

/** The form the script a worker serves registers, drawn with this schema and these values. */
const drawn = async (
  worker: string,
  form: Pick<ConfigFormProps, "schema" | "value">
) => {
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
      register: (...registered) => {
        forms.push(registered);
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
  return renderToStaticMarkup(
    createElement(Form, { ...form, id: worker, onChange: constVoid })
  );
};

for (const [worker, mark] of [
  ["todoist", ICONS.todoist],
  ["test-worker", ICONS["own-service"]],
] as const) {
  test(`the script ${worker} serves registers a form that draws its mark`, async () => {
    const markup = await drawn(worker, {
      schema: { properties: {} },
      value: {},
    });
    assert.ok(markup.includes(mark.path));
  });
}

test("a key shows its title, its help and whether one is selected", async () => {
  const markup = await drawn("test-worker", {
    schema: settingsFormat(
      Schema.Struct({
        shopKey: SecretRef.annotate({
          description: "The key the shop checks.",
          title: "Shop key",
        }),
      }),
      {}
    ),
    value: { shopKey: "secret://SHOP" },
  });
  for (const shown of [
    "Shop key",
    "The key the shop checks.",
    "Key selected",
  ]) {
    assert.ok(markup.includes(shown), shown);
  }
  assert.ok(!markup.includes("SHOP"));
});
