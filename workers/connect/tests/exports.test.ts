// What the README and service-contract.ts say each entry point re-exports, held true: every name
// of `connect/service-contract` through `connect/service`, and the six connect's own functions
// use through `connect/contracts`, each the same value, not a copy.
import assert from "node:assert/strict";

import * as contracts from "connect/contracts";
import * as kit from "connect/service";
import * as serviceContract from "connect/service-contract";
import { build } from "esbuild";
import { test } from "vitest";

test("connect/service re-exports every name of connect/service-contract", () => {
  for (const [name, value] of Object.entries(serviceContract)) {
    assert.equal(Reflect.get(kit, name), value, name);
  }
});

test("connect/contracts re-exports the names connect's own functions use", () => {
  for (const name of [
    "AccountLabel",
    "AccountNotFound",
    "AnswerTooLarge",
    "InputNotGiven",
    "ServiceUnavailable",
    "SignInRequired",
  ]) {
    assert.equal(
      Reflect.get(contracts, name),
      Reflect.get(serviceContract, name),
      name
    );
  }
});

test("a page that names what an input for one person can fail with carries none of connect's functions", async () => {
  const { outputFiles } = await build({
    bundle: true,
    format: "esm",
    minify: true,
    platform: "browser",
    stdin: {
      contents:
        'import { InputNotGiven } from "connect/service-contract"; console.log(InputNotGiven);',
      resolveDir: import.meta.dirname,
    },
    write: false,
  });
  const text = outputFiles[0]?.text ?? "";
  assert.match(text, /InputNotGiven/u);
  assert.doesNotMatch(text, /connect::/u);
});
