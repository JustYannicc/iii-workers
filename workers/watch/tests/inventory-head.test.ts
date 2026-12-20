import assert from "node:assert/strict";

import { test } from "vitest";

import { agreeing, authorize } from "../src/inventory-head.ts";
import type { HeadRow } from "../src/inventory-head.ts";
import { exposure, nextHead } from "../src/inventory-publisher.ts";
import { parseInventory, scopeOf } from "../src/scheduled-inventory.ts";
import { meteredExample } from "./metered-example.ts";

const {
  expected,
  readings: { now, provider },
} = meteredExample();
const providers = [provider, "second"];
const declared = {
  ...expected,
  aliases: ["a".repeat(64)],
  windows: expected.windows.map((w, i) => ({
    ...w,
    bucket: String(i).repeat(64),
  })),
};
const other = { ...declared, aliases: ["b".repeat(64)] };
const both = [declared, { ...declared, provider: "second" }];
const file = (issuedAt: number, declarations: readonly unknown[]) =>
  Buffer.from(
    JSON.stringify({
      schema: "watch-inventory-v1",
      pool: "fixture",
      issuedAt,
      expiresAt: issuedAt + 120_000,
      effectiveFrom: now - 4_000_000,
      effectiveUntil: now + 180_000_000,
      declarations,
    })
  );
const timed = (bytes: Buffer, scope = providers) => {
  const input = parseInventory(scope, "fixture", bytes, now + 30_000);
  assert.ok("declarations" in input);
  return input;
};
interface Named {
  readonly issuedAt: number;
  readonly digest: string;
}
const head = (input: Named, revision: number): HeadRow[] => [
  {
    revision: String(revision),
    issued: String(input.issuedAt),
    digest: input.digest,
  },
];
const proposal = (input: Named, revision: number) => ({ ...input, revision });
const older = timed(file(now, [declared]));
const newer = timed(file(now + 1000, []));
const view = (input: ReturnType<typeof authorize>) => {
  const scope = scopeOf(input);
  return { first: scope?.get(provider), second: scope?.get("second") };
};
const held = { first: null, second: null };

test("only the file the pool's head names keeps its declarations", () => {
  assert.deepEqual(view(authorize(older, head(older, 1))), {
    first: declared,
    second: null,
  });
  // Restored older bytes after a newer publication.
  assert.deepEqual(view(authorize(older, head(newer, 2))), held);
  // A head that was published and superseded before this file was read.
  const unseen = timed(file(now + 2000, [declared]));
  assert.equal(view(authorize(older, head(unseen, 4))).first, null);
  assert.equal(
    view(authorize(unseen, head(unseen, 4))).first?.provider,
    provider
  );
});

test("a provider the current publication no longer covers cannot be credited from an older file", () => {
  // Scope [A,B] publishes X, then scope [A] publishes Y, then X comes back.
  const x = timed(file(now, both));
  const y = timed(file(now + 1000, [declared]), [provider]);
  assert.deepEqual(view(authorize(x, head(x, 1))), {
    first: declared,
    second: both[1],
  });
  assert.equal(nextHead(head(x, 1), proposal(y, 2)), "advance");
  assert.deepEqual(view(authorize(x, head(y, 2))), held);
  const reread = timed(file(now + 1000, [declared]));
  assert.deepEqual(view(authorize(reread, head(y, 2))), {
    first: declared,
    second: null,
  });
});

test("the same issue time with other bytes, no publication or an untimed input holds", () => {
  const twin = timed(file(now, [other]));
  assert.equal(twin.issuedAt, older.issuedAt);
  assert.notEqual(twin.digest, older.digest);
  assert.deepEqual(view(authorize(twin, head(older, 1))), held);
  assert.deepEqual(view(authorize(older, head(older, 0))), held);
  assert.deepEqual(view(authorize(older, [])), held);
  assert.deepEqual(
    view(authorize(older, [...head(older, 1), ...head(older, 1)])),
    held
  );
  const [row] = head(older, 1);
  assert.ok(row);
  assert.deepEqual(view(authorize(older, [{ ...row, revision: "01" }])), held);
  // A failed lookup, and a map that never came from a timed file.
  assert.deepEqual(view(authorize(older, null)), held);
  const plain = new Map([[provider, declared]]);
  assert.deepEqual(
    [...(scopeOf(authorize(plain, head(older, 1))) ?? [])],
    [[provider, null]]
  );
  assert.equal(authorize(undefined, null), undefined);
});

test("a recheck counts a newer publication only where it declares the same", () => {
  const same = timed(file(now + 1000, [declared, both[1]]));
  assert.deepEqual(view(agreeing(older, same)), {
    first: declared,
    second: null,
  });
  const moved = timed(file(now + 1000, [other]));
  assert.deepEqual(view(agreeing(older, moved)), held);
  assert.deepEqual(view(agreeing(older, authorize(same, null))), held);
  assert.deepEqual(view(agreeing(undefined, same)), held);
});

test("the publisher repeats an equal head and refuses anything not newer", () => {
  const rows = head(older, 1);
  assert.equal(nextHead(rows, proposal(older, 1)), "same");
  assert.equal(nextHead(rows, proposal(newer, 2)), "advance");
  assert.equal(nextHead(rows, proposal(older, 2)), "refuse");
  assert.equal(nextHead(rows, proposal(newer, 1)), "refuse");
  const twin = timed(file(now, [other]));
  assert.equal(nextHead(rows, proposal(twin, 2)), "refuse");
  assert.equal(nextHead(head(newer, 2), proposal(older, 3)), "refuse");
  assert.equal(nextHead([], proposal(newer, 2)), "refuse");
});

test("the bytes appear only while the head still names them and they are unexpired", () => {
  const rows = head(older, 1);
  assert.equal(exposure(rows, proposal(older, 1), true), "expose");
  assert.equal(exposure(rows, proposal(older, 1), false), "expired");
  assert.equal(
    exposure(head(newer, 2), proposal(older, 1), true),
    "superseded"
  );
  assert.equal(
    exposure(head(newer, 2), proposal(older, 1), false),
    "superseded"
  );
  assert.equal(exposure([], proposal(older, 1), true), "superseded");
});
