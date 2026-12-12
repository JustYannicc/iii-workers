// The stand-in for connect (packages/google-suite/live/stand-in.ts) loads this worker's fakes, a
// list of them, one per service, beside modules that export one: each is loaded, in order, and a
// module that exports neither is refused by its path.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadFakes } from "../../../packages/google-suite/live/fakes.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

await test("a module's list of fakes is loaded whole, beside a module of one", async () => {
  const fakes = await loadFakes([
    here("../live/fake.ts"),
    here("../../gmail/live/fake.ts"),
  ]);
  const services = fakes.map((each) => each.service);
  assert.deepEqual(services.slice(0, 2), [
    "google-health",
    "google-health-heart-rhythm",
  ]);
  assert.ok(services.includes("google-health-nutrition"));
  assert.equal(services.at(-1), "gmail");
  assert.equal(new Set(services).size, services.length);
});

const moduleOf = (source: string) =>
  new URL(`data:text/javascript,${encodeURIComponent(source)}`);

await test("a module of one fake loads; one that exports no fake, or an empty list, is refused", async () => {
  const one = await loadFakes([
    moduleOf('export default { service: "one", answer: () => undefined };'),
  ]);
  assert.deepEqual(
    one.map((each) => each.service),
    ["one"]
  );
  const broken = [
    "export const other = 1;",
    "export default [];",
    'export default [{ service: "one", answer: () => undefined }, { service: 2 }];',
  ];
  await Promise.all(
    broken.map(async (source) => {
      await assert.rejects(
        loadFakes([moduleOf(source)]),
        /does not default-export a Fake or a list of them/u
      );
    })
  );
});
