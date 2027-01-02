import assert from "node:assert/strict";

import { test } from "vitest";

import { stillOut, untickedWords } from "../ui/src/agents-way-words.ts";
import type { AccountRow } from "../ui/src/suites.ts";

type Way = NonNullable<AccountRow["agentsWay"]>;
const UNTIL = "2027-01-31T23:00:00.000Z";
const ID = "00000000-0000-4000-8000-000000000001";
const NORMAL: Way = {
  account_id: ID,
  agents_after_untick: "by_date",
  agents_use: "api",
  api_until: UNTIL,
  ready: true,
  without_tool: "undecided",
};
const TOOLS: Way = { ...NORMAL, agents_use: "tools", without_tool: "refuse" };

test("how many places still have the sign-in, and what could not be checked", () => {
  const unknown =
    "iii couldn't check whether the normal sign-in is still somewhere else. It tries again.";
  const one =
    "The normal sign-in is still in 1 other place. iii tries again to take it back.";
  const three =
    "The normal sign-in is still in 3 other places. iii tries again to take it back.";
  assert.equal(stillOut({ copies: null, deliveries: null }), unknown);
  assert.equal(stillOut({ copies: null, deliveries: 0 }), unknown);
  assert.equal(stillOut({ copies: 1, deliveries: null }), `${one} ${unknown}`);
  assert.equal(stillOut({ copies: null, deliveries: 1 }), `${one} ${unknown}`);
  assert.equal(stillOut({ copies: 0, deliveries: 0 }), undefined);
  assert.equal(stillOut({ copies: 1, deliveries: 2 }), three);
  assert.equal(stillOut({ copies: 0, deliveries: 1 }), one);
});

test("the Swiss day before, the cutoff itself and the day after, for every kept answer", () => {
  const from = Date.parse(UNTIL);
  const stopped =
    "Agents can't use this account until you turn Example's tools on again, or turn off “Agents use Example's own tools”.";
  for (const now of [from - 86_400_000, from, from + 86_400_000]) {
    const words = (way: Way) => untickedWords("Example", way, now);
    assert.equal(words(NORMAL), undefined);
    assert.equal(words({ ...TOOLS, agents_after_untick: "api" }), undefined);
    assert.equal(words({ ...TOOLS, agents_after_untick: "refuse" }), stopped);
    assert.equal(
      words(TOOLS),
      now < from
        ? "Agents keep using this account the normal way until 31 January 2027. After that they can't use it until you turn Example's tools on again, or turn off “Agents use Example's own tools”. Example's rule for AI agents starts on 1 February."
        : stopped
    );
  }
});
