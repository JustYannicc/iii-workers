// What a person reads when a service does not say whose a key is: "refused" only when the service
// said 401, every other answer in a fixed phrase for its status, and never the service's own words,
// which may echo the key. A name the service gives that holds the key, or reads as one, is not kept.
import assert from "node:assert/strict";

import { Redacted } from "effect";
import { test } from "vitest";

import { keptIdentity } from "../src/api.ts";
import type { Service } from "../src/contracts.ts";
import { keyCheckRefusal } from "../src/keys.ts";

test("only a 401 says the key was refused; any other answer is a fixed phrase for its status", () => {
  assert.equal(
    keyCheckRefusal("Exa", 401),
    "Exa refused the key (HTTP 401). Check it was copied whole."
  );
  for (const status of [200, 402, 403, 404, 418, 429, 503]) {
    const said = keyCheckRefusal("Exa", status);
    assert.doesNotMatch(said, /refused/u);
    assert.match(said, /not necessarily your key/u);
  }
  assert.match(keyCheckRefusal("Exa", 403), /HTTP 403/u);
  assert.match(keyCheckRefusal("Exa", 503), /HTTP 503/u);
});

const KEY = "exa_live_Q7rT2mXv9KpL4wZs8NbH";

const service = (auth: Service["auth"]): Service => ({
  api: { base_url: "https://api.example.com" },
  auth,
  id: "exa",
  identity: { id: "id", name: "email", path: "/me" },
  name: "Exa",
});

const bearer = service({
  in: "header",
  name: "Authorization",
  prefix: "Bearer ",
  type: "api_key",
});

const kept = (id: string, name: string, key = KEY, on = bearer) =>
  keptIdentity(on, { id, name }, Redacted.make(key));

test("a name that holds nothing of the key is kept", () => {
  assert.deepEqual(kept("1234", "ada@example.com"), {
    id: "1234",
    name: "ada@example.com",
  });
  assert.deepEqual(kept("6f1c2d3e-4b5a-6978-8a9b-0c1d2e3f4a5b", "Ada"), {
    id: "6f1c2d3e-4b5a-6978-8a9b-0c1d2e3f4a5b",
    name: "Ada",
  });
});

test("a name that echoes the key, whole, in a piece, or with its case or separators changed, is not kept", () => {
  assert.equal(kept("1", KEY), undefined);
  assert.equal(kept("1", `key ${KEY.slice(4, 14)} is yours`), undefined);
  assert.equal(kept(KEY.toUpperCase(), "Ada"), undefined);
  assert.equal(kept("1", KEY.slice(0, 12).split("").join("-")), undefined);
});

test("a name that reads as a key is not kept, though it is not this one", () => {
  assert.equal(kept("1", "sk_9fQ2LmZ8xR4vT1yB7nW3kP0a"), undefined);
});

test("a basic key's user may be in the name; its key may not", () => {
  const basic = service({ in: "basic", type: "api_key" });
  const token = "ada@example.com:Q7rT2mXv9KpL4wZs";
  assert.deepEqual(kept("1", "ada@example.com", token, basic), {
    id: "1",
    name: "ada@example.com",
  });
  assert.equal(kept("1", "Q7rT2mXv9KpL", token, basic), undefined);
});

test("a key shorter than a piece is caught when echoed whole", () => {
  assert.equal(kept("1", "your key is ab12x", "ab12x"), undefined);
  assert.deepEqual(kept("1", "Ada", "ab12x"), { id: "1", name: "Ada" });
});
