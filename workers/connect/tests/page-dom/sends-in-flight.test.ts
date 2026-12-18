// The page's guard on what hands on a credential: one send per key at a time, held until it
// settles however it settles, so a row drawn again while its call is pending sends nothing more.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { appSend, keySend } from "../../ui/src/actions.ts";
import { sendsInFlight } from "../../ui/src/one-send.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type { SuiteRow } from "../../ui/src/suites.ts";

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has ${id}`);
  return found;
};

test("a second send of the same key while the first is pending sends nothing", async () => {
  const sent: string[] = [];
  const answer = Promise.withResolvers<undefined>();
  const sends = sendsInFlight(() => {
    // The page draws its rows again here.
  });
  const key = keySend(suite("notes"));
  const first = sends.run(key, async () => {
    sent.push("first");
    await answer.promise;
  });
  // The row is drawn again, as choosing another tab of the list and back does, and pressed again.
  assert.equal(sends.has(key), true, "the redrawn row sees the send pending");
  await sends.run(key, async () => {
    sent.push("again");
    await Promise.resolve();
  });
  assert.deepEqual(sent, ["first"]);
  answer.resolve(undefined);
  await first;
  assert.equal(sends.has(key), false, "released once connect answers");
});

test("a send that fails is released too, so it can be pressed again", async () => {
  const sends = sendsInFlight(() => {
    // Nothing to draw here.
  });
  const key = appSend(suite("zendesk"));
  await sends.run(key, async () => {
    await Promise.reject(new Error("refused"));
  });
  assert.equal(sends.has(key), false);
  const sent: string[] = [];
  await sends.run(key, async () => {
    sent.push("again");
    await Promise.resolve();
  });
  assert.deepEqual(sent, ["again"]);
});

test("sends of different things do not hold each other", async () => {
  const sends = sendsInFlight(() => {
    // Nothing to draw here.
  });
  const answer = Promise.withResolvers<undefined>();
  const first = sends.run(keySend(suite("notes")), async () => {
    await answer.promise;
  });
  const sent: string[] = [];
  await sends.run(appSend(suite("zendesk")), async () => {
    sent.push("app");
    await Promise.resolve();
  });
  assert.deepEqual(sent, ["app"]);
  answer.resolve(undefined);
  await first;
});
