// The sync server is started with its user's password as a hash only: what spawn receives holds no
// plaintext, Anki's PASSWORDS_HASHED form, and the same value at every start, since Anki keys a
// device's session on it. That Anki's server accepts the hash is the integration suite's sync.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { expect, test } from "vitest";

import { serverEnvironment } from "../src/server.ts";

const account = { password: "correct horse 50%", username: "me" };
const at = { host: "127.0.0.1", port: 27_702 };
const environment = async (password = account.password) =>
  await Effect.runPromise(
    serverEnvironment("/data/anki", { ...account, password }, at)
  );

test("the sync server's environment holds a hash of the password, never the password", async () => {
  const env = await environment();
  for (const value of Object.values(env)) {
    assert.ok(!value.includes(account.password), value);
  }
  expect(env).toMatchObject({
    PASSWORDS_HASHED: "1",
    SYNC_BASE: "/data/anki/server",
    SYNC_HOST: "127.0.0.1",
    SYNC_PORT: "27702",
  });
  assert.match(
    env.SYNC_USER1,
    /^me:\$pbkdf2-sha256\$i=600000,l=32\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u
  );
});

test("the same account gives the same value at every start, another password another", async () => {
  const [first, again, other] = await Promise.all([
    environment(),
    environment(),
    environment("another password"),
  ]);
  assert.equal(first.SYNC_USER1, again.SYNC_USER1);
  assert.notEqual(first.SYNC_USER1, other.SYNC_USER1);
});
