import { homedir } from "node:os";

import { observe } from "./local.ts";

const run = async () => {
  const client = process.argv.at(2);
  if (client !== "claude" && client !== "codex") {
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  const input: AsyncIterable<Buffer> = process.stdin;
  for await (const chunk of input) {
    bytes += chunk.length;
    if (bytes > 4 * 1024 * 1024) {
      return;
    }
    chunks.push(chunk);
  }
  observe(
    homedir(),
    client,
    Buffer.concat(chunks).toString("utf-8"),
    Date.now()
  );
};

// No output or nonzero status, even on parse, lock, disk or configuration errors.
run().catch(() => {
  process.exitCode = 0;
});
