// Without the switch there is no sign-in for agents: whatever a service says of its tools and a
// press names, every answer, every event and every stored record is what it is without that.
import assert from "node:assert/strict";

import { test } from "vitest";

import { lifeOf } from "./agents-off-world.ts";
import type { Describe } from "./agents-off-world.ts";

const asItIs: Describe = (_id, service) => service;
/** Mail with tools of its own, which say what they need. */
const withTools: Describe = (id, service) =>
  id === "mail"
    ? {
        ...service,
        api: {
          ...service.api,
          tools: {
            names: ["list"],
            scopes: ["mail.tools"],
            url: `${service.api.base_url}/mcp`,
          },
        },
      }
    : service;
/** Without the lines of what mail's own description says of its tools. */
const withoutTheirs = (lines: readonly string[]) =>
  lines
    .join("\n")
    .replaceAll(/,\n *"tools": \{[^{}]*\}/gu, "")
    .split("\n");

test("an account's whole life is the same, whatever its services say and a press names", async () => {
  const plain = await lifeOf(asItIs);
  assert.ok(plain.length > 1000, String(plain.length));
  assert.ok(!plain.join("\n").includes("agent"));
  assert.deepEqual(withoutTheirs(await lifeOf(withTools)), plain);
  assert.deepEqual(await lifeOf(asItIs, ["google-agent-tools"]), plain);
});
