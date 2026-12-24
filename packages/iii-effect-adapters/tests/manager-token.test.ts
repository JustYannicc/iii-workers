// The caller's half of the manager token: read only where secrets::status says it is, never from
// any other file, and nothing at all for a secrets worker from before the token.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Logger } from "effect";
import type { Schema } from "effect";
import { testLayer } from "iii-effect";
import { afterAll, beforeAll, test } from "vitest";

import {
  announcesManagerToken,
  managerToken,
  takesManagerToken,
} from "../src/manager-token.ts";
import { presentManagerToken } from "../src/secrets-manager.ts";

const TOKEN = "iiism_0123456789abcdef0123456789abcdef";
let dir = "";

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "manager-token-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true });
});

const inFile = (file: string) => ({
  manager: { token_file: file, token_source: "file" },
});
const written = (name: string, text: string) => {
  const folder = mkdtempSync(path.join(dir, "case-"));
  const file = path.join(folder, name);
  writeFileSync(file, text);
  return file;
};

test("the token is read from the file secrets::status names, without its line end", () => {
  const file = written("manager.token", `${TOKEN}\n`);
  assert.equal(managerToken(inFile(file), undefined), TOKEN);
  // The variable is not used when the worker uses its file.
  assert.equal(
    managerToken(inFile("/missing/manager.token"), TOKEN),
    undefined
  );
});

test("a secrets worker that announces no token gets none", () => {
  for (const status of [
    { backend: "onepassword", count: 0, keep_in_vault: [] },
    { manager: null },
    { manager: { token_source: "elsewhere" } },
    null,
    "ok",
  ]) {
    assert.equal(managerToken(status, TOKEN), undefined);
  }
});

test("no other file is ever read", () => {
  const folder = path.join(mkdtempSync(path.join(dir, "case-")), "sub");
  mkdirSync(path.join(folder, "manager.token"), { recursive: true });
  for (const file of [
    written("id_ed25519", TOKEN),
    written("manager.token", "long enough, but it is not a token at all"),
    written("manager.token", "short"),
    written("manager.token", "a".repeat(5000)),
    path.join(folder, "manager.token"),
    "manager.token",
  ]) {
    assert.equal(managerToken(inFile(file), undefined), undefined, file);
  }
});

test("the variable is used only when the worker uses it", () => {
  const status = { manager: { token_source: "env" } };
  assert.equal(managerToken(status, ` ${TOKEN} `), TOKEN);
  assert.equal(managerToken(status, "short"), undefined);
});

test("only the four changes take the token by themselves", () => {
  for (const id of ["set", "access", "import", "delete"]) {
    assert.equal(takesManagerToken(`secrets::${id}`), true, id);
  }
  for (const id of ["get", "list", "status", "resolve", "compare-and-set"]) {
    assert.equal(takesManagerToken(`secrets::${id}`), false, id);
  }
});

const warned: string[] = [];
const warnings = Logger.layer([
  Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") {
      warned.push(String(message));
    }
  }),
]);

const presented = async (answer: Effect.Effect<Schema.Json>) =>
  await Effect.runPromise(
    presentManagerToken.pipe(
      Effect.provide(
        Layer.merge(
          testLayer({
            intercept: ({ functionId }, proceed) =>
              functionId === "secrets::status" ? answer : proceed,
            name: "sample",
          }),
          warnings
        )
      ),
      Effect.scoped
    )
  );

test("a change is made without the token when the secrets worker does not say where it is", async () => {
  const file = written("manager.token", TOKEN);
  assert.deepEqual(await presented(Effect.succeed(inFile(file))), {
    manager_token: TOKEN,
  });
  assert.deepEqual(await presented(Effect.succeed({ count: 1 })), {});
  assert.deepEqual(warned, []);
  const unreadable = inFile("/missing/manager.token");
  assert.equal(announcesManagerToken(unreadable), true);
  assert.deepEqual(await presented(Effect.succeed(unreadable)), {});
  assert.equal(warned.length, 1);
  assert.deepEqual(await presented(Effect.die("away")), {});
  assert.equal(warned.length, 2);
});
