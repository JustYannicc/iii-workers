// What a person reads when a service does not say whose a key is: "refused" only when the service
// said 401, and otherwise what it answered, in its own words when they are short and plain.
import assert from "node:assert/strict";

import { test } from "vitest";

import { vendorSaid } from "../src/api.ts";
import { keyCheckRefusal } from "../src/keys.ts";

test("only a 401 says the key was refused; any other answer is passed on as the service's", () => {
  assert.equal(
    keyCheckRefusal("Exa", 401, undefined),
    "Exa refused the key (HTTP 401). Check it was copied whole."
  );
  const forbidden = keyCheckRefusal(
    "Exa",
    403,
    "Websets is not enabled for this key"
  );
  assert.doesNotMatch(forbidden, /refused/u);
  assert.match(forbidden, /HTTP 403/u);
  assert.match(forbidden, /"Websets is not enabled for this key"/u);
  assert.match(forbidden, /The key is kept/u);
});

const KEY = "k-1";

test("a 200 that is not the service's own answer points at the address, not the key", () => {
  const unexpected = keyCheckRefusal("Exa", 200, undefined);
  assert.match(unexpected, /not as Exa does/u);
  assert.match(unexpected, /Check the address/u);
  assert.doesNotMatch(unexpected, /refused/u);
});

test("a service's own words are passed on only when short and plain", () => {
  assert.equal(
    vendorSaid({ body: { message: "Invalid API key" } }, KEY),
    "Invalid API key"
  );
  assert.equal(vendorSaid({ body: { error: "forbidden" } }, KEY), "forbidden");
  assert.equal(vendorSaid({ body: "  Not allowed  " }, KEY), "Not allowed");
  assert.equal(vendorSaid({ body: { error: { code: 1 } } }, KEY), undefined);
  assert.equal(vendorSaid({ body: "x y ".repeat(60) }, KEY), undefined);
  assert.equal(
    vendorSaid({ body: "<html><body>Forbidden</body></html>" }, KEY),
    undefined
  );
  assert.equal(vendorSaid({ body: "" }, KEY), undefined);
});

test("a message that echoes the key, or anything as long as one, is never passed on", () => {
  assert.equal(
    vendorSaid({ body: { message: `Key ${KEY} is not allowed` } }, KEY),
    undefined
  );
  assert.equal(
    vendorSaid(
      {
        body: { message: "Key exa_live_abcdefghijklmnopqrstuvwxyz is invalid" },
      },
      KEY
    ),
    undefined
  );
});
