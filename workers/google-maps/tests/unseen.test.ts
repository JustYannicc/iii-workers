// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeShareList } from "../src/contracts.ts";
import { shareListLine } from "../src/refused-lines.ts";
import { describing } from "../src/takes.ts";

const engine = serve(describing(describeShareList, shareListLine)).pipe(
  Layer.provideMerge(testLayer())
);
const lineOf = async (name: string) =>
  await Effect.runPromise(
    call(describeShareList, { arguments: { name } }).pipe(
      Effect.map(({ summary }) => summary),
      Effect.provide(engine)
    )
  );

test("two names of a list that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
