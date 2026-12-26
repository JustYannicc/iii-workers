// @vitest-environment happy-dom
// What connect's pages observe, against connect's own contracts. iii refuses an observer of a function
// that says `observable: false`, which the stand-in console does not: the page would say so in the
// console's log each time it opens, and read everything again whenever the person comes back to it.
import assert from "node:assert/strict";

import * as Predicate from "effect/Predicate";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import * as contracts from "../../src/contracts.ts";
import { answers } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

const HIDDEN: ReadonlySet<string> = new Set(
  Object.values(contracts).flatMap((each) =>
    Predicate.hasProperty(each, "observable") &&
    each.observable === false &&
    Predicate.hasProperty(each, "id") &&
    Predicate.isString(each.id)
      ? [each.id]
      : []
  )
);

test("neither page observes a function that nobody can observe", async () => {
  assert.ok(HIDDEN.has("connect::inputs::remove"));
  const client = fakeConsole(answers([]));
  const { open } = await mountConnections(client);
  const seen = new Set(client.observers.map(({ source }) => source));
  await open("connect-coding-agents");
  for (const { source } of client.observers) {
    seen.add(source);
  }
  // What tells the page that an input was removed.
  assert.ok(seen.has("connect::inputs::on-changed"));
  assert.deepEqual(
    [...seen].filter((id) => HIDDEN.has(id)),
    []
  );
});
