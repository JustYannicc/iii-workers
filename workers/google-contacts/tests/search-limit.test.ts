import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { searchPeople } from "../src/contracts.ts";
import { account, functions } from "./support.ts";

test("only the sources that filled the limit may have more, even on a cold search", async () => {
  const { run } = withConnect(
    functions([
      account("personal", ["google-contacts"]),
      account("work", ["google-contacts"]),
    ]),
    (asked) => {
      const saved = asked.path === "/v1/people:searchContacts";
      const full = saved === (asked.account === "personal");
      const results = Array.from({ length: full ? 10 : 9 }, (_, i) => ({
        person: { resourceName: `${saved ? "people" : "otherContacts"}/c${i}` },
      }));
      return {
        body: asked.query?.query === "" ? {} : { results },
        status: 200,
      };
    }
  );
  const result = await run(call(searchPeople, { query: "a" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.possibly_more, [
    { account: "personal", source: "contacts" },
    { account: "work", source: "other_contacts" },
  ]);
  assert.deepEqual(result.success.search_again, ["personal", "work"]);
  assert.deepEqual(result.success.missed, []);
});

test("a smaller limit applies to both sources separately", async () => {
  const { run } = withConnect(functions(), {
    body: { results: [{ person: { resourceName: "people/c1" } }] },
    status: 200,
  });
  const result = await run(
    call(searchPeople, { account: "work", limit: 1, query: "a" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.possibly_more, [
    { account: "work", source: "contacts" },
    { account: "work", source: "other_contacts" },
  ]);
});
