import assert from "node:assert/strict";
import { test } from "node:test";

import { affected } from "./changed-workers.ts";
import { optsIn, publishedSha256, standing } from "./registry.ts";

await test("a worker is published only when its package.json opts in", () => {
  assert.equal(optsIn({ iii: { publish: true }, private: true }), true);
  assert.equal(optsIn({ private: true }), false);
  assert.equal(optsIn({ iii: { publish: "yes" } }), false);
  assert.equal(optsIn({ iii: {} }), false);
});

await test("a published version with other bytes asks for a bump", () => {
  assert.equal(standing("a", undefined), "new");
  assert.equal(standing("a", "a"), "published");
  assert.equal(standing("a", "b"), "bump");
});

const answering =
  (status: number, body: unknown): typeof fetch =>
  // oxlint-disable-next-line require-await -- fetch's shape
  async () =>
    Response.json(body, { status });

await test("the registry's digest, absence, or a refusal that stops the check", async () => {
  assert.equal(
    await publishedSha256(
      "reader",
      "0.2.0",
      answering(200, { name: "reader", sha256: "abc", version: "0.2.0" })
    ),
    "abc"
  );
  assert.equal(
    await publishedSha256(
      "reader",
      "0.2.0",
      answering(404, { error: "Worker or version not found" })
    ),
    undefined
  );
  // Published for another engine line: a new version is the only fix, so it reads as a bump.
  assert.equal(
    standing(
      "abc",
      await publishedSha256(
        "reader",
        "0.2.0",
        answering(409, { code: "incompatible_engine" })
      )
    ),
    "bump"
  );
  await assert.rejects(
    publishedSha256("reader", "0.2.0", answering(503, { error: "down" })),
    /503/u
  );
});

await test("the workers a change reaches", () => {
  const workers = [
    { folder: "connect", name: "connect", uses: ["iii-effect"] },
    { folder: "todoist", name: "todoist", uses: ["connect"] },
    { folder: "media", name: "media", uses: [] },
    { folder: "reader", name: "reader", uses: ["media", "address-guard"] },
  ];
  assert.deepEqual(affected(["workers/media/src/a.ts"], workers), [
    "media",
    "reader",
  ]);
  assert.deepEqual(affected(["workers/todoist/README.md"], workers), [
    "todoist",
  ]);
  assert.deepEqual(affected(["docs/publishing.md", "AGENTS.md"], workers), []);
  assert.deepEqual(affected(["packages/iii-effect/src/serve.ts"], workers), [
    "connect",
    "media",
    "reader",
    "todoist",
  ]);
  assert.deepEqual(affected(["workers/gone/src/a.ts"], workers), []);
});
