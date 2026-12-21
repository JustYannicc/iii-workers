// Synthetic worker backend for one managed Linux release rehearsal.
// Values stay in the runner's persistent engine state and never enter stdout.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";

import { registerWorker } from "iii-sdk";

const name = "proof-vault";
const file = "/run/pool/state/proof-vault.json";
const values = new Map<string, string>(
  Object.entries(
    JSON.parse(readFileSync(file, "utf8")) as Record<string, string>
  )
);

const persist = () => {
  const temporary = `${file}.${randomUUID()}`;
  writeFileSync(temporary, JSON.stringify(Object.fromEntries(values)), {
    mode: 0o600,
  });
  // Rename keeps replacement releases from seeing a partial store.
  renameSync(temporary, file);
};

const worker = registerWorker(process.env.III_URL, {
  enableMetricsReporting: false,
  workerName: name,
});
const authorized = async (id: unknown) => {
  if (typeof id !== "string" || id.length === 0) return false;
  try {
    const result = (await worker.call({
      function_id: "engine::workers::list",
      payload: {},
      timeoutMs: 3000,
    })) as {
      workers?: Array<{ id?: string; name?: string; namespace?: string }>;
    };
    return (
      result.workers?.some(
        (row) =>
          row.id === id &&
          row.name === "secrets" &&
          (row.namespace == null || row.namespace === "default")
      ) === true
    );
  } catch {
    return false;
  }
};
const refused = {
  error: { code: "SECRET_FORBIDDEN", message: "Caller refused." },
};

worker.registerFunction(
  `${name}::secrets::put`,
  async (input: {
    name?: unknown;
    value?: unknown;
    _caller_worker_id?: unknown;
  }) => {
    if (!(await authorized(input._caller_worker_id))) return refused;
    if (typeof input.name !== "string" || typeof input.value !== "string") {
      return { error: { code: "SECRET_INVALID", message: "Input refused." } };
    }
    const reference = `ref-${randomUUID()}`;
    values.set(reference, input.value);
    persist();
    return { reference };
  },
  {
    description: "Stores a synthetic value for the managed Linux proof.",
    observable: false,
  }
);

worker.registerFunction(
  `${name}::secrets::get`,
  async (input: { reference?: unknown; _caller_worker_id?: unknown }) => {
    if (!(await authorized(input._caller_worker_id))) return refused;
    return typeof input.reference === "string" && values.has(input.reference)
      ? { value: values.get(input.reference) }
      : { error: { code: "SECRET_NOT_FOUND", message: "Value unavailable." } };
  },
  {
    description: "Reads a synthetic value for the managed Linux proof.",
    observable: false,
  }
);

worker.registerFunction(
  `${name}::secrets::delete`,
  async (input: { reference?: unknown; _caller_worker_id?: unknown }) => {
    if (!(await authorized(input._caller_worker_id))) return refused;
    const deleted =
      typeof input.reference === "string" && values.delete(input.reference);
    if (deleted) persist();
    return { deleted };
  },
  {
    description: "Deletes a synthetic value for the managed Linux proof.",
    observable: false,
  }
);
