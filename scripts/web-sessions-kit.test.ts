import assert from "node:assert/strict";
import { test } from "node:test";

import { kitProblems } from "./web-sessions-kit.ts";

await test("calling web-sessions::run past the kit fails, naming the line and the fix", () => {
  const text = `import { call } from "iii-effect";\nimport { run as go } from "web-sessions/contracts";\nexport const r = call(go, {});\n`;
  assert.match(
    kitProblems("shop", [{ path: "src/r.ts", text }]).join(","),
    /src\/r\.ts:3: calls web-sessions::run itself.*<site>\.run/u
  );
});

await test("the kit's own run, another contract, and web-sessions itself pass", () => {
  const kit = `import { defineSite } from "web-sessions/site";\nexport const r = shop.run({ intent: "read", steps: [] });\n`;
  const other = `import { call } from "iii-effect";\nimport { json } from "web-sessions/contracts";\nexport const r = call(json, {});\n`;
  const own = `import { call } from "iii-effect";\nimport { run } from "web-sessions/contracts";\nexport const r = call(run, {});\n`;
  assert.deepEqual(kitProblems("shop", [{ path: "src/a.ts", text: kit }]), []);
  assert.deepEqual(
    kitProblems("shop", [{ path: "src/b.ts", text: other }]),
    []
  );
  assert.deepEqual(
    kitProblems("web-sessions", [{ path: "src/c.ts", text: own }]),
    []
  );
});
