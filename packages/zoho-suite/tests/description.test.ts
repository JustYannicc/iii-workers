// The suite's description against what connect checks when a service registers, and at each
// data centre.
import assert from "node:assert/strict";
import { test } from "node:test";

import { whyNot } from "../../../workers/connect/src/services.ts";
import { isSite } from "../../../workers/connect/src/sites.ts";
import { DATA_CENTRES, zoho } from "../src/index.ts";

const people = zoho({
  host: "people",
  id: "zoho-people",
  name: "Zoho People",
  scopes: ["ZOHOPEOPLE.attendance.ALL"],
});

await test("connect takes a Zoho product's description", () => {
  assert.equal(whyNot(people), undefined);
});

await test("every Zoho data centre is a site, and an address elsewhere is not", () => {
  for (const centre of DATA_CENTRES) {
    assert.equal(isSite(people, centre), true, centre);
  }
  // check-public: allow-next-line names that must be refused, nobody's machine
  for (const other of ["127.0.0.1", "localhost", "zoho", "intranet.local"]) {
    assert.equal(isSite(people, other), false, other);
  }
});
