// The door's offer, built from contracts as serve registers them: never a page-only function, one
// whose answer is a credential, or one that needs a person's approval of each call. `pnpm check:worker` runs the same check on every worker.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import type { ListedFunction } from "../workers/mcp-apps/src/engine.ts";
import { offerOf, toolName } from "../workers/mcp-apps/src/offer.ts";
import type { Offer, Offered } from "../workers/mcp-apps/src/offer.ts";
import { doorOfferProblems, listedOf } from "./door-offer.ts";

const Message = Schema.Struct({ message: Schema.String });
const base = { input: Message, output: Message };

const SHOP = [
  defineFunction({
    ...base,
    description: "Shows.",
    id: "shop::show",
    readOnly: true,
    view: "show",
  }),
  defineFunction({
    ...base,
    callers: "app",
    description: "Cancels, from the console page.",
    id: "shop::cancel",
    visibility: ["app"],
  }),
  defineFunction({
    ...base,
    description: "Signs the person's browser in.",
    id: "shop::sign-in",
    readOnly: true,
    returnsCredential: "the person's browser",
    visibility: ["app"],
  }),
  defineFunction({
    ...base,
    callers: "any",
    description: "Pays for the order.",
    id: "shop::pay",
    onBehalf: "spends",
    visibility: ["model", "app"],
  }),
  defineFunction({
    ...base,
    callers: "any",
    description: "Shouts, for the view.",
    id: "shop::shout",
    readOnly: true,
    visibility: ["app"],
  }),
];

/** A door that offered every function with ui, whatever its marks. */
const everything = (
  _app: string,
  functions: readonly ListedFunction[]
): Offer => ({
  left: [],
  tools: new Map(
    functions.flatMap((entry): [string, Offered][] =>
      entry.metadata?.ui === undefined
        ? []
        : [
            [
              toolName(entry.function_id),
              {
                description: entry.function_id,
                id: entry.function_id,
                name: toolName(entry.function_id),
                readOnly: false,
                toolResult: false,
                view: undefined,
                visibility: ["model"],
              },
            ],
          ]
    )
  ),
});

test("the door's offer of a worker's contracts leaves out callers: \"app\", returnsCredential and receipt onBehalf functions", () => {
  const offer = offerOf("shop", listedOf("shop", SHOP));
  assert.deepEqual([...offer.tools.keys()].toSorted(), [
    "shop__shout",
    "shop__show",
  ]);
  assert.deepEqual(doorOfferProblems("shop", SHOP), []);
});

test("a door that offered every function with ui would be caught, naming the fix", () => {
  const problems = doorOfferProblems("shop", SHOP, everything);
  assert.equal(problems.length, 3);
  assert.match(problems[0] ?? "", /^shop::cancel is callers: "app"/u);
  assert.match(problems[1] ?? "", /^shop::sign-in is returnsCredential/u);
  assert.match(problems[2] ?? "", /^shop::pay is onBehalf: "spends"/u);
  for (const problem of problems) {
    assert.match(problem, /Fix: /u);
  }
});
