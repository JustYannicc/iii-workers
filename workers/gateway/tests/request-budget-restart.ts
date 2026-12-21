// Run with node tests/request-budget-restart.ts. Each process opens a new
// router and loopback socket. Only the provisioned SQLite row survives.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { allowance, create, fixture } from "./request-budget-fixture.ts";
import { loopback } from "./request-budget-socket.ts";

const boot = async (file: string, initial: boolean) => {
  const a = allowance(undefined, file);
  const f = fixture(a.store);
  const server = await loopback(f);
  try {
    const client = await server.connect();
    assert.equal(await client.exchange(create(!initial).body), "forwarded");
    if (!initial) {
      assert.equal(await client.exchange(create().body), "exhausted");
    }
    assert.equal(f.sent.length, 1);
    assert.equal(a.debits().at(-1)?.id, f.sent[0]?.ticket.id);
  } finally {
    await server.close();
    a.close();
  }
};

const restart = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "gateway-budget-"));
  try {
    const file = path.join(directory, "budget.sqlite");
    allowance(2, file).close();
    for (const phase of ["first", "next"]) {
      execFileSync(process.execPath, [import.meta.filename, file, phase], {
        stdio: "inherit",
      });
    }
    const a = allowance(undefined, file);
    try {
      assert.deepEqual(
        a.debits().map(({ kind }) => kind),
        ["prepare", "generate"]
      );
    } finally {
      a.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};
const [file, phase] = process.argv.slice(2);
if (file === undefined) {
  restart();
} else {
  await boot(file, phase === "first");
}
