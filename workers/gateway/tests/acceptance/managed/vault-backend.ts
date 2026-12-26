// The real secrets worker calls this disposable value store. Record only the
// synthetic slot name and when a write occurred. Values never reach a file.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { registerWorker } from "iii-sdk";

import { until } from "./processes.ts";

const { VAULT_NAME: name, VAULT_DIR: dir, III_URL: url } = process.env;
if (name === undefined || dir === undefined || url === undefined) {
  throw new Error("Missing vault fixture settings");
}
const values = new Map<string, string>();
let pendingRead: string | undefined;
const worker = registerWorker(url, {
  enableMetricsReporting: false,
  otel: { serviceName: name },
  workerName: name,
});
interface Reference {
  readonly reference: string;
}
interface Put {
  readonly name: string;
  readonly value: string;
}

worker.registerFunction(
  `${name}::secrets::put`,
  async (payload: Put) => {
    const pause = path.join(dir, "vault-pause");
    if (existsSync(pause)) {
      writeFileSync(path.join(dir, "vault-paused"), String(Date.now()));
      await until(
        "vault-write-released",
        () => (existsSync(pause) ? undefined : true),
        20_000,
        20
      );
    }
    const reference = `ref-${randomUUID()}`;
    values.set(reference, payload.value);
    if (existsSync(path.join(dir, "hold-readback"))) {
      pendingRead = reference;
    }
    appendFileSync(
      path.join(dir, "vault-puts.jsonl"),
      `${JSON.stringify({ name: payload.name, at: Date.now() })}\n`
    );
    return { reference };
  },
  { description: "Keep a synthetic vault value for this run." }
);

worker.registerFunction(
  `${name}::secrets::get`,
  async ({ reference }: Reference) => {
    if (reference === pendingRead) {
      pendingRead = undefined;
      writeFileSync(path.join(dir, "reading-replacement"), "ready");
      await until(
        "readback-released",
        () => (existsSync(path.join(dir, "hold-readback")) ? undefined : true),
        10_000,
        20
      );
    }
    return { value: values.get(reference) ?? null };
  },
  { description: "Read a synthetic vault value by reference." }
);
worker.registerFunction(
  `${name}::secrets::delete`,
  async ({ reference }: Reference) =>
    await Promise.resolve({ deleted: values.delete(reference) }),
  { description: "Drop a synthetic vault value by reference." }
);
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    process.exit(0);
  });
}
