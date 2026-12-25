// A sign-in stopped by the person, as Cancel stops it. What Cancel leaves to end goes on in the
// worker after it has answered, so the test looks on while that same worker runs.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";

import { cancel } from "../src/contracts.ts";
import type { World } from "./world.ts";

export const cancelled = async (
  w: World,
  sign: typeof cancel.input.Type,
  after: () => Promise<void>
) => {
  const answer = await w.run(
    Effect.tap(call(cancel, sign), (answered) =>
      Effect.promise(async () => {
        assert.deepEqual(answered, { cancelled: true });
        await after();
      })
    ),
    "connect"
  );
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
};
