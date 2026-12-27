import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";

import { test } from "vitest";

import { proxyClient } from "../src/proxy/client.ts";
import { usageHeader, usageCheck } from "../src/proxy/usage-shape.ts";

test("private inventory preserves usable routes and drops a broken usage header as a whole", async () => {
  const dir = mkdtempSync("/tmp/usage-");
  const socket = `${dir}/in`;
  const routes = [
    {
      account: "one",
      aliases: [],
      billing: "quota",
      connected: true,
      healthy: true,
      maxStreams: 1,
      model: "test",
      observedAt: 1,
      provider: "claude",
      restriction: null,
      windows: [],
    },
  ];
  let header: string | string[] | undefined;
  const broken: (string | string[])[] = [];
  const server = createServer((_request, response) => {
    header = broken.shift() ?? header;
    if (header !== undefined) {
      response.setHeader(usageHeader, header);
    }
    response.end(JSON.stringify(routes));
  });
  try {
    server.listen(socket);
    await once(server, "listening");
    const client = proxyClient(socket, randomBytes(32).toString("hex"));
    const read = async () => {
      const rows = await client.inventory();
      assert.deepEqual(rows, routes);
      return rows;
    };
    assert.equal(usageCheck(await read()), undefined);
    header = "v1;claude=checked;codex=unchecked";
    const first = await read();
    header = "v1;claude=checked,unknown_field;codex=unchecked,additional_limit";
    assert.deepEqual(usageCheck(await read()), {
      checked: ["claude"],
      codes: ["claude_unknown_field", "codex_additional_limit"],
    });
    header =
      "v1;claude=checked;codex=unchecked,credits_available,credits_unclear";
    assert.deepEqual(usageCheck(await read()), {
      checked: ["claude"],
      codes: ["codex_credits_available", "codex_credits_unclear"],
    });
    broken.push(
      "v1;claude=checked,credits_available;codex=checked",
      "",
      "private".repeat(100),
      [header, header],
      "v1;claude=checked;codex=checked,private",
      "v1;claude=checked;codex=checked,extra_usage_enabled",
      "v1;claude=checked,unknown_field,unknown_field;codex=checked",
      "v1;claude=checked;claude=checked",
      "v1;claude=checked;codex=",
      "v2;claude=checked;codex=checked"
    );
    const responses = await Promise.all(broken.map(read));
    for (const rows of responses) {
      assert.deepEqual(usageCheck(rows), {
        checked: [],
        codes: ["invalid_header"],
      });
    }
    assert.deepEqual(usageCheck(first), { checked: ["claude"], codes: [] });
  } finally {
    server.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
