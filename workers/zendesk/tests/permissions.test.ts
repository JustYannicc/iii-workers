// What iii-permissions.yaml opens to agents is exactly what changes nothing: every readOnly
// function, and no function that writes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { Schema } from "effect";
import { test } from "vitest";

import * as exported from "../src/contracts.ts";

const isContract = Schema.is(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^zendesk::/u)),
    readOnly: Schema.optionalKey(Schema.Boolean),
  })
);
const contracts = Object.values(exported).filter(isContract);

test("agents may call every read without approval and no write", async () => {
  const file = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = new Set(
    [...file.matchAll(/^ {2}- (?<id>zendesk::[a-z:-]+)$/gmu)].map(
      (line) => line.groups?.id
    )
  );
  const reads = new Set(
    contracts
      .filter(({ readOnly }) => readOnly === true)
      .map((contract) => contract.id)
  );
  assert.deepEqual(open, reads);
  assert.match(file, /^ {2}- "!zendesk::on-config-change"$/mu);
});
