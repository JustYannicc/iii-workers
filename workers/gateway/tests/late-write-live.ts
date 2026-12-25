// Can a write the store finishes late bring back a signed-out account?
// Run against the shipped secrets worker on this worktree's scratch engine:
//   pnpm engine --with '{"worker":"package://secrets","version":"0.2.6","config_override":{"backend":{"provider":"worker","worker":"slowstore"},"key_file":"<dir>/master.key"}}'
//   node --env-file=../../.env tests/late-write-live.ts
// The store behind it is made up. Like the 1Password worker it does one write
// at a time, and finishes one it began although nobody waits for it any more.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

const url = process.env.III_URL ?? "";
assert.match(url, /^ws:\/\/127\.0\.0\.1:(?!49134)\d+$/u);
const name = `pool.late-${randomBytes(4).toString("hex")}`;
const items = new Map<string, string>();
let made = 0;
let hang: Promise<undefined> | undefined;
let queue: Promise<unknown> = Promise.resolve();

const store = registerWorker(url, { workerName: "slowstore" });
const serve = (
  verb: string,
  run: (input: { value: string; reference: string }) => Promise<object>
) =>
  store.registerFunction(`slowstore::secrets::${verb}`, run, {
    description: `A made-up store's ${verb}.`,
    metadata: { observable: false },
  });
serve("put", async ({ value }) => {
  const write = queue.then(async () => {
    await hang;
    made += 1;
    items.set(`item-${made}`, value);
    return { reference: `item-${made}` };
  });
  queue = write;
  return await write;
});
serve("get", async ({ reference }) => {
  const value = items.get(reference);
  return await Promise.resolve(
    value === undefined
      ? { error: { code: "SECRET_NOT_FOUND", message: "none" } }
      : { value }
  );
});
serve(
  "delete",
  async ({ reference }) =>
    await Promise.resolve({ deleted: items.delete(reference) })
);

const pools = registerWorker(url, { workerName: "pools" });
interface Payload {
  readonly consumers?: readonly string[];
  readonly expected?: string | null;
  readonly name?: string;
  readonly ref?: string;
  readonly value?: string;
}
const ask = async <A>(functionId: string, payload: Payload) =>
  await pools.call<Payload, A>({
    function_id: functionId,
    payload,
    timeoutMs: 10_000,
  });
const swap = async (expected: string | null, value: string) => {
  try {
    const { swapped } = await ask<{ swapped: boolean }>(
      "secrets::compare-and-set",
      {
        name,
        expected,
        value,
        ...(expected === null && { consumers: ["pools"] }),
      }
    );
    return swapped ? "swapped" : "refused";
  } catch (error) {
    return /SECRET_[A-Z_]+|BACKEND_[A-Z_]+|TIMEOUT/u.exec(
      `${String(error)} ${JSON.stringify(error)}`
    )?.[0];
  }
};
const current = async () => {
  const { value } = await ask<{ value: string }>("secrets::resolve", {
    ref: `secret://${name}`,
  });
  return value;
};
const landed = (value: string) => [...items.values()].includes(value);

await delay(1500);
const sealed = (word: string) => `${word}-${randomBytes(16).toString("hex")}`;
const claim = sealed("claim");
const renewed = sealed("renewed");
const empty = sealed("empty");
try {
  assert.equal(await swap(null, claim), "swapped");
  const first = Promise.withResolvers<undefined>();
  hang = first.promise;
  // The renewal's second write hangs. The secrets worker gives up on it.
  const started = performance.now();
  assert.equal(await swap(claim, renewed), "SECRET_BACKEND_UNAVAILABLE");
  const gaveUp = Math.round(performance.now() - started);
  // The sign-out comes while that write is still at the store.
  assert.equal(await swap(claim, empty), "SECRET_BACKEND_UNAVAILABLE");
  assert.equal(await current(), claim);
  first.resolve(undefined);
  hang = undefined;
  await queue;
  await delay(500);
  assert.ok(landed(renewed) && landed(empty));
  // Both landed late, and the record still names the item it named before.
  assert.equal(await current(), claim);
  // The repeated sign-out counts, whatever landed before it.
  assert.equal(await swap(claim, empty), "swapped");
  assert.equal(await current(), empty);
  assert.equal(await swap(claim, renewed), "refused");
  // A write under way when the sign-out completes: it finishes last.
  const second = Promise.withResolvers<undefined>();
  hang = second.promise;
  const late = swap(empty, sealed("next"));
  await delay(300);
  hang = undefined;
  const meanwhile = queue;
  queue = Promise.resolve();
  const marker = sealed("empty");
  assert.equal(await swap(empty, marker), "swapped");
  second.resolve(undefined);
  await meanwhile;
  assert.equal(await late, "refused");
  assert.equal(await current(), marker);
  await delay(500);
  const left = [...items.values()].filter((value) => value !== marker);
  process.stdout.write(
    `${JSON.stringify({ gaveUpMs: gaveUp, leftBehind: left.map((value) => value.split("-")[0]) })}\n`
  );
} finally {
  await ask("secrets::delete", { name });
  await Promise.all([pools.shutdown(), store.shutdown()]);
}
// The second hang never ends, and the SDK keeps the process alive.
process.exit();
