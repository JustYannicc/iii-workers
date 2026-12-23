// The groups a person ticks for a coding agent's key (workers/connect/src/agent-key-groups.ts) name
// functions of other workers by id. Each must be one its worker still has, and a plain read any agent
// may call: never one a page alone may call, one that answers a credential, a write, or one that is
// not built yet, which would reach keys made before anyone knew what it reads.
import assert from "node:assert/strict";
import path from "node:path";

import { test } from "vitest";

import { FUNCTION_GROUPS } from "../workers/connect/src/agent-key-groups.ts";
import { isInternal, namedContracts } from "./worker-contracts.ts";

const ids = FUNCTION_GROUPS.flatMap(({ functions }) => functions);
const workerOf = (id: string) => id.split("::")[0] ?? "";

test("every function is in one group, and all of them together fit in one key", () => {
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length <= 256);
  assert.ok(FUNCTION_GROUPS.every(({ functions }) => functions.length > 0));
});

test.each([...new Set(ids.map(workerOf))])(
  "%s still offers agents each read a group names",
  async (worker) => {
    const dir = path.join(import.meta.dirname, "../workers", worker);
    const contracts = await namedContracts(dir);
    const specs = new Map(contracts.map(({ spec }) => [spec.id, spec]));
    for (const id of ids.filter((each) => workerOf(each) === worker)) {
      const spec = specs.get(id);
      assert.ok(spec, `${id} is gone: take it off its group`);
      assert.doesNotMatch(spec.description, /not offered yet|deprecated/iu, id);
      assert.deepEqual(
        {
          callers: spec.callers === "app",
          credential: spec.returnsCredential !== undefined,
          internal: isInternal(spec),
          model: spec.visibility?.includes("model") ?? true,
          onBehalf: spec.onBehalf,
          private: spec.private,
          readOnly: spec.readOnly,
        },
        {
          callers: false,
          credential: false,
          internal: false,
          model: true,
          onBehalf: undefined,
          private: false,
          readOnly: true,
        },
        id
      );
    }
  }
);
