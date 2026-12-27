// Run the shipped restore command as the restore login, with its private
// input files in one folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const example = (name: string) =>
  path.join(
    import.meta.dirname,
    `../../../packages/pool-restore/examples/${name}.sql`
  );
export const readerFile = example("reader");
export const enableFile = example("enable-reader");
export const readerGrants = readFileSync(readerFile, "utf-8");
export const enableReader = readFileSync(enableFile, "utf-8");

interface Target {
  readonly port: number;
  readonly database: string;
  readonly fencedAtMs: number;
}

export const restoreCommand = (dir: string, password: string) => {
  const file = (name: string) => path.join(dir, name);
  const save = (name: string, value: string | Buffer) => {
    writeFileSync(file(name), value, { mode: 0o600 });
  };
  const policyKey = (name: string) => {
    const keys = generateKeyPairSync("ed25519");
    save(name, keys.privateKey.export({ format: "der", type: "pkcs8" }));
    return keys.publicKey
      .export({ format: "der", type: "spki" })
      .toString("hex");
  };
  const keys = {
    accessKey: policyKey("ACCESS"),
    telemetryKey: policyKey("TELEMETRY"),
    manifestKey: policyKey("MANIFEST"),
  };
  const policy = (
    firstBucket: number,
    restartFrom?: number,
    toolWeeks?: true
  ) => {
    save(
      "POLICY",
      JSON.stringify({
        ...keys,
        maxAgeMs: 600_000,
        coverage: {
          pool: "example",
          firstBucket,
          intervalDays: 181,
          restartFrom,
          toolWeeks,
        },
      })
    );
  };
  const run = (
    operation: string,
    { port, database, fencedAtMs }: Target,
    expected?: string
  ) => {
    save(
      "FENCE",
      JSON.stringify({ database, fencedAtMs, isolated: true, operation })
    );
    save(
      "dsn",
      `postgresql://pool_restore:${password}@127.0.0.1:${port}/${database}`
    );
    const inputs = [
      "FENCE",
      "POLICY",
      "EVIDENCE",
      ...(operation === "capture"
        ? ["ACCESS", "TELEMETRY", "MANIFEST", "TRANSFER"]
        : ["PIN"]),
    ];
    const result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "../src/restore/command.ts"), operation],
      {
        env: {
          POOL_DATABASE_URL_FILE: file("dsn"),
          ...Object.fromEntries(
            inputs.map((name) => [`POOL_RESTORE_${name}_FILE`, file(name)])
          ),
        },
        encoding: "utf-8",
        timeout: 30_000,
      }
    );
    if (expected === undefined) {
      assert.equal(result.stderr, "");
      assert.equal(result.status, 0, `${operation} did not match`);
      if (operation === "capture") {
        assert.equal(result.stdout, "captured\n");
        assert.equal(statSync(file("EVIDENCE")).mode % 0o1000, 0o600);
        assert.equal(statSync(file("TRANSFER")).mode % 0o1000, 0o600);
        const transfer = readFileSync(file("TRANSFER"), "utf-8");
        assert.ok(/^[a-f0-9]{64}$/u.test(transfer));
        save("PIN", transfer);
        rmSync(file("TRANSFER"));
      } else {
        assert.equal(
          result.stdout,
          operation === "check"
            ? "managed evidence_matches\n"
            : "telemetry evidence_matches\n"
        );
      }
    } else {
      assert.equal(result.stdout, "");
      assert.equal(result.stderr.includes("private_marker"), false);
      assert.equal(result.stderr, `hold ${expected}\n`);
      assert.equal(result.status, 1);
    }
    console.log(operation, expected ?? "passed");
  };
  return { file, save, policy, run };
};
