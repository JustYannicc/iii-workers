// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "health::ingest": { records: [] },
        "health::sync": { providers: ["withings"] },
      },
      exported: Object.values(contracts),
      takesMore: {
        "health::ingest":
          "The clients that push are released apart from this worker, and a newer one may send more.",
      },
    }),
    []
  );
});

test("forgetting refuses a field it does not take, by its name", () => {
  const source = Schema.decodeUnknownSync(contracts.forgetSource.input);
  const everything = Schema.decodeUnknownSync(contracts.forgetEverything.input);
  source({ provider: "withings" });
  everything({ confirm: "forget everything" });
  assert.throws(
    () => source({ acount: "home", provider: "withings" }),
    /it takes no field acount/u
  );
  assert.throws(
    () => everything({ confirm: "forget everything", provider: "withings" }),
    /it takes no field provider/u
  );
});
