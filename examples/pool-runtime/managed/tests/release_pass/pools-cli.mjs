// The members' and administrators' command, unchanged. Only the desktop's keychain and browser are made up.
// What it printed and what its keychain holds go back to the parent over a private pipe, never into a log.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  clock,
  NoticeError,
} from "../../../../../packages/pools-cli/src/access.ts";
import { run } from "../../../../../packages/pools-cli/src/cli.ts";

const input = JSON.parse(readFileSync(0, "utf8"));
const { home, issuer, args, slot } = input;
const told = [];
let stored = input.stored ?? null;
let key = null;
const returned = async (address, query) => {
  const callback = new URL(address);
  callback.search = new URLSearchParams(query).toString();
  const reply = await fetch(callback, { redirect: "error" });
  assert.equal(reply.status, 200);
};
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
  tell(text) {
    told.push(text);
  },
  writeKey(value) {
    key = value;
  },
  async openBrowser(open) {
    if (open.startsWith("https://auth.openai.com/oauth/authorize?")) {
      const asked = new URL(open).searchParams;
      await returned(asked.get("redirect_uri"), {
        code: `made-up-code-${slot}`,
        state: asked.get("state"),
      });
      return;
    }
    const link = await fetch(open, { redirect: "manual" });
    assert.equal(link.status, 302);
    const url = new URL(link.headers.get("location"));
    assert.equal(url.origin, issuer);
    const answer = await fetch(url, { redirect: "error" });
    const { state, code } = await answer.json();
    await returned(url.searchParams.get("redirect_uri"), { code, state });
  },
};

let error = null;
try {
  await run(terminal, args);
} catch (failure) {
  if (!(failure instanceof NoticeError)) {
    throw failure;
  }
  error = failure.message;
}
process.stdout.write(JSON.stringify({ stored, told, key, error }));
