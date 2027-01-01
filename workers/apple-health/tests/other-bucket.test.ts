// Every function that takes an export refuses another bucket than its own before it asks storage.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { importExport } from "../src/contracts.ts";
import { getEcg, listEcgs } from "../src/contracts/ecgs.ts";
import {
  getCharacteristics,
  listAudiograms,
  listHrvBeats,
  listMetadata,
  listOtherRecords,
  listVisionPrescriptions,
  listWorkoutEvents,
} from "../src/contracts/reads.ts";
import { bucket, run } from "./harness.ts";

const at = { bucket: "elsewhere", key: "export.zip" };
/** Why it is refused, of whichever function. */
const refusal = <A, E>(ask: Effect.Effect<A, E, IIIWorker>) =>
  ask.pipe(
    Effect.flip,
    Effect.map((failure) => JSON.stringify(failure)),
    Effect.mapError(() => "it was not refused")
  );
const asks = [
  refusal(call(importExport, at)),
  refusal(call(getEcg, { ...at, ecg: "ecg_2024-03-11_1.csv" })),
  refusal(call(listEcgs, at)),
  refusal(call(getCharacteristics, at)),
  refusal(call(listAudiograms, at)),
  refusal(call(listHrvBeats, at)),
  refusal(call(listMetadata, at)),
  refusal(call(listOtherRecords, at)),
  refusal(call(listVisionPrescriptions, at)),
  refusal(call(listWorkoutEvents, at)),
];

test("an export in another bucket is refused, and storage is not asked", async () => {
  const asked: string[] = [];
  const { result } = await run(() => Effect.all(asks), {
    intercept: ({ functionId }, proceed) => {
      if (functionId.startsWith("storage::")) {
        asked.push(functionId);
      }
      return proceed;
    },
    objects: bucket({}),
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  for (const failure of result.success) {
    assert.match(failure, /Exports are read from one bucket/u);
  }
  assert.deepEqual(asked, []);
});
