// What a person reads when a service does not say whose a key is: "refused" only when the service
// said 401, every other answer in a fixed phrase for its status, and never the service's own words,
// which may echo the key. A name the service gives that holds the key, or reads as one, is not kept.
import assert from "node:assert/strict";

import { Effect, Option, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { test } from "vitest";

import { keptIdentity, whoIs } from "../src/api.ts";
import type { Service } from "../src/contracts.ts";
import { keyCheckRefusal } from "../src/keys.ts";
import { knowService } from "../src/said.ts";
import { makeWorld } from "./harness.ts";

const EXA = { id: "exa", name: "Exa" };
// The registry holds it, as connect's would once it registered.
knowService(EXA);

test("only a 401 says the key was refused; any other answer is a fixed phrase for its status", () => {
  assert.equal(
    keyCheckRefusal(EXA, 401).text,
    "Exa refused the key (HTTP 401). Check it was copied whole."
  );
  for (const status of [200, 402, 403, 404, 418, 429, 503]) {
    const said = keyCheckRefusal(EXA, status).text;
    assert.doesNotMatch(said, /refused/u);
    assert.match(said, /not necessarily your key/u);
  }
  assert.match(keyCheckRefusal(EXA, 403).text, /HTTP 403/u);
  assert.match(keyCheckRefusal(EXA, 503).text, /HTTP 503/u);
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

/** Only the id stands for whom: the name was dropped. */
const idOnly = { id: "1", name: "1" };

test("a name that echoes the key, whole, in a piece, or with its case or separators changed, is dropped for the id", () => {
  assert.deepEqual(kept("1", KEY), idOnly);
  assert.deepEqual(kept("1", `key ${KEY.slice(4, 14)} is yours`), idOnly);
  assert.deepEqual(kept("1", KEY.slice(0, 12).split("").join("-")), idOnly);
});

test("an id that echoes the key, or is not an id, refuses the identity", () => {
  assert.equal(kept(KEY.toUpperCase(), "Ada"), undefined);
  assert.equal(kept("<b>1</b>", "Ada"), undefined);
  assert.equal(kept("1 2", "Ada"), undefined);
});

test("a name that reads as a key, or is neither an email nor a plain name, is dropped for the id", () => {
  assert.deepEqual(kept("1", "sk_9fQ2LmZ8xR4vT1yB7nW3kP0a"), idOnly);
  assert.deepEqual(kept("1", "<script>x</script>"), idOnly);
  assert.deepEqual(kept("1", "Ada Lovelace"), {
    id: "1",
    name: "Ada Lovelace",
  });
});

test("a basic key's user may be in the name; its key may not", () => {
  const basic = service({ in: "basic", type: "api_key" });
  const token = "ada@example.com:Q7rT2mXv9KpL4wZs";
  assert.deepEqual(kept("1", "ada@example.com", token, basic), {
    id: "1",
    name: "ada@example.com",
  });
  assert.deepEqual(kept("1", "Q7rT2mXv9KpL", token, basic), idOnly);
});

test("a key shorter than a piece is caught when echoed whole", () => {
  assert.deepEqual(kept("1", "your key is ab12x", "ab12x"), idOnly);
  assert.equal(kept("ab12x", "Ada", "ab12x"), undefined);
  assert.deepEqual(kept("1", "Ada", "ab12x"), { id: "1", name: "Ada" });
});

// GET /v2/user, fields from https://vercel.com/docs/rest-api/reference/endpoints/user/get-the-user
const user = { email: "ada@example.com", id: "aB7kP2sT9xY4mN8qR6vW3zH5" };
const fields = { id: "user.id", name: "user.email", path: "/v2/user" };
const opaque: Service = { ...bearer, identity: { ...fields, opaque_id: true } };

test("only an opaque id may look like a key in the user answer", async () => {
  const check = async (on: Service) =>
    await whoIs(on, Redacted.make(KEY)).pipe(
      Effect.provideService(FetchHttpClient.Fetch, async () => {
        await Promise.resolve();
        return Response.json({ user });
      }),
      Effect.provide(makeWorld().layer),
      Effect.runPromise
    );
  assert.deepEqual(
    await check({ ...bearer, identity: fields }),
    Option.some({
      identity: undefined,
      status: 200,
      withheld: true,
    })
  );
  assert.deepEqual(
    await check(opaque),
    Option.some({
      identity: { id: user.id, name: user.email },
      status: 200,
    })
  );
});

test("opaque ids still have to be ids and cannot echo the key", () => {
  assert.equal(kept("bad id", user.email, KEY, opaque), undefined);
  assert.equal(
    kept(`user-${KEY.slice(9, 17)}`, user.email, KEY, opaque),
    undefined
  );
});

test("an opaque id changes no name check", () => {
  for (const name of ["<b>Ada</b>", KEY.slice(9, 17), `other${user.id}`]) {
    assert.deepEqual(kept(user.id, name, KEY, opaque), {
      id: user.id,
      name: user.id,
    });
  }
});
