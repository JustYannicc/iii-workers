// A bundle is ready only when the engine attributes its contracts to this worker.
// The exported contracts include stock slots such as Connect's auth::get_token.
import { existsSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import {
  configChangeId,
  connectionsId,
  settingsContentId,
  settingsStatusId,
  uiContentId,
} from "../packages/iii-effect/src/ids.ts";
import { viewReaderId } from "../packages/iii-effect/src/view-spec.ts";
import { generatedRegistrations } from "./generated-registrations.ts";
import { namedContracts } from "./worker-contracts.ts";

export const expectedRegistrations = async (
  name: string,
  dir: string,
  env: Readonly<Record<string, string | undefined>> = process.env
) => {
  // Watch provides settings only inside the monitoring layer that also serves its sample job.
  const monitoring =
    name === "watch" && env.POOL_WATCH_CONFIG_FILE !== undefined;
  const settings =
    name === "watch"
      ? monitoring
      : existsSync(path.join(dir, "src/settings.ts"));
  const named = await namedContracts(dir);
  // Gateway answers for the pool's console port only when it is started for one, and connect lets an
  // account's agents be set to a service's own tools only where a sign-in for agents is allowed.
  const unserved = [
    ...(name === "gateway" && env.GATEWAY_MANAGED_CONSOLE !== "1"
      ? ["gateway::console::"]
      : []),
    ...(name === "connect" && env.CONNECT_AGENT_SIGN_IN !== "1"
      ? ["connect::accounts::agents-way"]
      : []),
  ];
  const contracts = named.filter(
    ({ spec }) => !unserved.some((start) => spec.id.startsWith(start))
  );
  return [
    ...contracts.map(({ spec }) => spec.id),
    ...generatedRegistrations(name, dir, contracts),
    connectionsId(name),
    ...(monitoring ? ["watch::sample"] : []),
    ...(settings
      ? [configChangeId(name), settingsContentId(name), settingsStatusId(name)]
      : []),
    ...(existsSync(path.join(dir, "ui")) ? [uiContentId(name)] : []),
    ...(contracts.some(({ spec }) => spec.view !== undefined)
      ? [viewReaderId(name)]
      : []),
  ];
};

export const decodeListing = Schema.decodeUnknownSync(
  Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        function_id: Schema.String,
        worker_name: Schema.optional(Schema.NullOr(Schema.String)),
      })
    ),
  })
);

export const decodeWorkers = Schema.decodeUnknownSync(
  Schema.Struct({
    workers: Schema.Array(Schema.Struct({ name: Schema.String })),
  })
);

// The function listing identifies owners by name. A running copy would be indistinguishable.
export const assertAvailable = (
  name: string,
  answer: ReturnType<typeof decodeWorkers>
) => {
  if (answer.workers.some((worker) => worker.name === name)) {
    throw new Error(
      `${name} is already connected. Stop it before starting the bundle.`
    );
  }
};

// Like iii's interface capture, require three unchanged, nonempty samples. A failed read,
// a missing id or a late registration resets the count.
export const registrationCheck = (
  name: string,
  expected: readonly string[]
) => {
  let previous = new Set<string>();
  let samples = 0;
  return (answer: ReturnType<typeof decodeListing> | null) => {
    const rows = answer?.functions ?? [];
    const ids = new Set(
      rows
        .filter((row) => row.worker_name === name)
        .map((row) => row.function_id)
    );
    const missing = expected.filter((id) => !ids.has(id));
    const unchanged =
      ids.size === previous.size && [...ids].every((id) => previous.has(id));
    if (ids.size === 0 || missing.length > 0) {
      samples = 0;
    } else {
      samples = unchanged ? samples + 1 : 1;
    }
    previous = ids;
    return { missing, ready: samples >= 3 };
  };
};
