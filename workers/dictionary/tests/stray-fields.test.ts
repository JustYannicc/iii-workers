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
        "dictionary::add": { replaces: ["signal box"], word: "Signalbox" },
        "dictionary::approve": { word: "Signalbox" },
        "dictionary::import": {
          entries: [{ word: "Signalbox" }],
          source: "import:notes",
        },
        "dictionary::remove": { word: "Signalbox" },
        "dictionary::used": { words: ["Signalbox"] },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});

test("a field inside an entry of an import is refused by where it stands", () => {
  const entry = { say: { respell: "SIG-nul-box" }, word: "Signalbox" };
  const take = Schema.decodeUnknownSync(contracts.importEntries.input);
  take({ entries: [entry] });
  assert.throws(
    () =>
      take({
        entries: [
          entry,
          { ...entry, say: { ...entry.say, spelled: "x" }, uses: 3 },
        ],
      }),
    /it takes no field entries\[1\]\.say\.spelled, entries\[1\]\.uses/u
  );
});
