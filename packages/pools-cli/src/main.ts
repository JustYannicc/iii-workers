#!/usr/bin/env node
import { fstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";

import { Effect } from "effect";

import { NoticeError, clock } from "./access.ts";
import { openBrowser } from "./browser.ts";
import { run } from "./cli.ts";

const tell = (message: string) => {
  process.stderr.write(`${message}\n`);
};

const main = async () => {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  const vault = new AsyncEntry("pools-cli", "session", {
    linux: { store: "secret-service" },
  });
  const stream = fstatSync(process.stdout.fd);
  await run(
    {
      ...clock,
      vault,
      request: fetch,
      openBrowser,
      tell,
      home: homedir(),
      env: process.env,
      node: process.execPath,
      script: realpathSync(process.argv[1] ?? ""),
      tty: !stream.isFIFO() && !stream.isSocket(),
      stderrTTY: process.stderr.isTTY,
      writeKey: (key) => {
        process.stdout.write(`${key}\n`);
      },
    },
    process.argv.slice(2)
  );
};

const program = Effect.tryPromise({
  try: main,
  catch: (error) =>
    error instanceof NoticeError
      ? error.message
      : "Operation failed. Check the OS keychain, installation and local file permissions.",
}).pipe(
  Effect.match({
    onSuccess: () => {
      process.exitCode = 0;
    },
    onFailure: (message) => {
      tell(message);
      process.exitCode = 1;
    },
  })
);
void Effect.runPromise(program);
