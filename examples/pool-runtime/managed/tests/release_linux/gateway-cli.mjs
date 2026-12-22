// Run the CLI's command dispatcher unchanged. Test adapters replace only
// the desktop keychain and browser. Requests use Node fetch and verified TLS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  clock,
  NoticeError,
} from "../../../../../packages/pools-cli/src/access.ts";
import { run } from "../../../../../packages/pools-cli/src/cli.ts";

const { home, origin, issuer, args } = JSON.parse(readFileSync(0, "utf8"));
let stored = null;
let issued = false;
const terminal = {
  ...clock,
  request: fetch,
  home,
  env: {},
  node: process.execPath,
  script: process.argv[1],
  tty: false,
  stderrTTY: false,
  vault: {
    getPassword: async () => stored,
    setPassword: async (value) => {
      stored = value;
    },
    deleteCredential: async () => {
      stored = null;
      return true;
    },
  },
  tell() {},
  writeKey(value) {
    assert.match(value, /^[\w-]{43}$/u);
    issued = true;
  },
  async openBrowser(open) {
    const link = await fetch(open, { redirect: "manual" });
    assert.equal(link.status, 302);
    const url = new URL(link.headers.get("location"));
    assert.equal(url.origin, issuer);
    const callback = new URL(url.searchParams.get("redirect_uri"));
    assert.equal(callback.origin, new URL(open).origin);
    const response = await fetch(url, { redirect: "error" });
    const { state, code } = await response.json();
    callback.search = new URLSearchParams({ code, state }).toString();
    assert.equal((await fetch(callback, { redirect: "error" })).status, 200);
  },
};

try {
  await run(terminal, [...args, "--url", origin]);
  if (args[0] === "login") {
    await run(terminal, ["key", "--url", origin]);
    assert(issued);
  }
  process.stdout.write("ok");
} catch (error) {
  if (!(error instanceof NoticeError)) throw error;
  // Only a private pipe to the parent for exact comparison.
  process.stdout.write(error.message);
  process.exitCode = 1;
}
