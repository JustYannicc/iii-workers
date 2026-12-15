// The sync server is started with its user's password as a hash only: what spawn receives holds no
// plaintext, Anki's PASSWORDS_HASHED form, and the same value at every start for one folder, since
// Anki keys a device's session on it. That Anki's server accepts the hash is the integration
// suite's sync.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { afterAll, expect, test } from "vitest";

import { serverEnvironment } from "../src/server.ts";

const account = { password: "correct horse 50%", username: "me" };
const at = { host: "127.0.0.1", port: 27_702 };
const folders = [
  mkdtempSync(path.join(tmpdir(), "anki-salt-")),
  mkdtempSync(path.join(tmpdir(), "anki-salt-")),
];
afterAll(() => {
  for (const folder of folders) {
    rmSync(folder, { force: true, recursive: true });
  }
});
const [one = "", two = ""] = folders;
const environment = async (folder: string, password = account.password) =>
  await Effect.runPromise(
    serverEnvironment(folder, { ...account, password }, at)
  );

test("the sync server's environment holds a hash of the password, never the password", async () => {
  const env = await environment(one);
  for (const value of Object.values(env)) {
    assert.ok(!value.includes(account.password), value);
  }
  expect(env).toMatchObject({
    PASSWORDS_HASHED: "1",
    SYNC_BASE: path.join(one, "server"),
    SYNC_HOST: "127.0.0.1",
    SYNC_PORT: "27702",
  });
  assert.match(
    env.SYNC_USER1,
    /^me:\$pbkdf2-sha256\$i=600000,l=32\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u
  );
  // The salt is kept in the folder, readable by its owner only.
  const salt = path.join(one, "server", "sync-salt");
  assert.match(readFileSync(salt, "utf-8"), /^[A-Za-z0-9+/]{22}\n$/u);
  assert.equal(statSync(salt).mode.toString(8).slice(-3), "600");
});

test("one folder gives the same value at every start; another folder or password another", async () => {
  const first = await environment(one);
  const [again, elsewhere, other] = await Promise.all([
    environment(one),
    environment(two),
    environment(one, "another password"),
  ]);
  assert.equal(first.SYNC_USER1, again.SYNC_USER1);
  assert.notEqual(first.SYNC_USER1, elsewhere.SYNC_USER1);
  assert.notEqual(first.SYNC_USER1, other.SYNC_USER1);
});
