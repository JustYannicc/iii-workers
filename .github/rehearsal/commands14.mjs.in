// One command of the members' CLI, unchanged, with a made-up keychain and a browser that approves at once.
// Answers what the command told the person and how it ended.
import { readFileSync } from "node:fs";

import {
  clock,
  NoticeError,
} from "../../../../../packages/pools-cli/src/access.ts";
import { run } from "../../../../../packages/pools-cli/src/cli.ts";

const { home, origin, issuer, args } = JSON.parse(readFileSync(0, "utf8"));
let stored = null;
const told = [];
const approve = async (open) => {
  const provider = new URL(open);
  if (["auth.openai.com", "claude.ai"].includes(provider.hostname)) {
    const back = new URL(provider.searchParams.get("redirect_uri"));
    back.search = new URLSearchParams({
      code: `made-up-code-${args.at(-1)}`,
      state: provider.searchParams.get("state"),
    }).toString();
    await fetch(back, { redirect: "error" });
    return;
  }
  const link = await fetch(open, { redirect: "manual" });
  const url = new URL(link.headers.get("location"));
  if (url.origin !== issuer) {
    throw new Error("unexpected issuer");
  }
  const callback = new URL(url.searchParams.get("redirect_uri"));
  const { state, code } = await (await fetch(url, { redirect: "error" })).json();
  callback.search = new URLSearchParams({ code, state }).toString();
  await fetch(callback, { redirect: "error" });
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
  tell: (line) => {
    told.push(line);
  },
  writeKey() {},
  openBrowser: approve,
};
let ended = "ok";
try {
  await run(terminal, [...args, "--url", origin]);
  if (args[0] === "login") {
    await run(terminal, ["key", "--url", origin]);
  }
} catch (error) {
  if (!(error instanceof NoticeError)) {
    throw error;
  }
  ended = "refused";
  told.push(error.message);
}
process.stdout.write(JSON.stringify({ ended, told }));
