// The worker and the command may start at the same moment, on a list that isn't there yet.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { afterAll, beforeAll, test } from "vitest";

import { keyFile } from "./key-device.ts";

const source = new URL("../src/key-list.ts", import.meta.url).href;
const PROGRAM = `const { openKeyList } = await import(${JSON.stringify(source)});
process.once("message", (files) => {
  for (const file of files) openKeyList(file).close();
  process.disconnect();
});
process.send("ready");`;

const both = [0, 1].map(() =>
  spawn(process.execPath, ["--input-type=module", "-e", PROGRAM], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  })
);

beforeAll(async () => {
  await Promise.all(
    both.map(async (one) => {
      await once(one, "message");
    })
  );
});

afterAll(() => {
  for (const one of both) {
    one.kill();
  }
});

test("two processes may open a new list at once", async () => {
  const files = Array.from({ length: 150 }, () => keyFile());
  const ended = both.map(async (one) => {
    await once(one, "exit");
    return one.exitCode;
  });
  for (const one of both) {
    one.send(files);
  }
  assert.deepEqual(await Promise.all(ended), [0, 0]);
});
