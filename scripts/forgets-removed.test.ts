import assert from "node:assert/strict";

import { test } from "vitest";

import { forgetsRemovedProblems } from "./forgets-removed.ts";

const service = {
  path: "src/service.ts",
  text: 'import { defineService } from "connect/service";',
};
const polling = (rest: string) => ({
  path: "src/events.ts",
  text: `import { changes } from "iii-effect-adapters/changes";\nexport const events = changes({ event });\n${rest}`,
});

test("a poll of a connected account must hand on what it keeps", () => {
  assert.match(
    forgetsRemovedProblems([
      service,
      polling("const owner = ownerOf(found);"),
    ])[0] ?? "",
    /^src\/events\.ts keeps a cursor/u
  );
  assert.deepEqual(
    forgetsRemovedProblems([
      service,
      polling(
        "const owner = ownerOf(found);\nforgetsRemoved({ kept: [events.kept] });"
      ),
    ]),
    []
  );
});

test("a worker without a connected account has nothing to forget", () => {
  assert.deepEqual(forgetsRemovedProblems([polling("")]), []);
});

test("a poll that never says whose its cursor is fails, though its records are handed on", () => {
  assert.match(
    forgetsRemovedProblems([
      service,
      polling("forgetsRemoved({ kept: [events.kept] });"),
    ])[0] ?? "",
    /no poll says whose it is/u
  );
});
