import assert from "node:assert/strict";

import { test } from "vitest";

import { run } from "../src/cli.ts";
import { fixture } from "./fixture.ts";

test("a local gateway poll limit adds five seconds before the next grant", async () => {
  const f = fixture();
  const origin = "https://example.com";
  f.replies.push(
    Response.json(f.start),
    Response.json({ source: "gateway", error: "slow_down" }, { status: 400 }),
    Response.json(f.grant)
  );
  await run(f.rt, ["login", "--url", origin]);
  assert.deepEqual(f.delays, [2000, 7000]);
  const stored = await f.rt.vault.getPassword();
  assert.equal(stored, JSON.stringify({ origin, ...f.grant }));
});
