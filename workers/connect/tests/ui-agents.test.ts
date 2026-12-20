// The coding agents card's writes (ui/src/state.ts) over an in-memory console client: an add and a
// Revoke each call connect's own function with exactly what was asked and say what they did, out
// loud and under the form; a refusal is said in the page's own words with which agent it was for;
// Revoke of an agent already gone says so; Revoke asks once and acts only on yes; an empty name
// adds nothing; and each row says when the agent was added.
import assert from "node:assert/strict";

import { Schema } from "effect";
import * as Effect from "effect/Effect";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import { ServiceUnavailable } from "../src/contracts.ts";
import { unavailable } from "../src/failures.ts";
import { say } from "../src/said.ts";
import {
  addressLine,
  agentAdded,
  agentRevoked,
  madeLine,
  NAME_NEEDED,
  nameOf,
  revokeAfterAsking,
  revokeAsk,
} from "../ui/src/agents.ts";
import type { AgentRow, RevokeQuestion } from "../ui/src/agents.ts";
import {
  agentsNotice,
  announcement,
  createMcpClient,
  revokeMcpClient,
} from "../ui/src/state.ts";

/** Waits until a write the page set has landed or failed. */
const settled = async (
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
) =>
  await Effect.runPromise(
    Effect.exit(
      AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true })
    )
  );

test("adding an agent calls connect with its name and says it was added, out loud and under the form", async () => {
  const console = fakeConsole(() => ({ id: "laptop", label: "Laptop" }));
  const registry = console.registry();
  registry.set(createMcpClient, { label: "Laptop" });
  await settled(registry, createMcpClient);
  assert.deepEqual(console.calls, [
    {
      functionId: "connect::mcp-clients::create",
      payload: { label: "Laptop" },
    },
  ]);
  assert.deepEqual(registry.get(agentsNotice), {
    failed: false,
    text: agentAdded("Laptop"),
  });
  assert.equal(registry.get(announcement)?.text, agentAdded("Laptop"));
});

test("only a separate verification could mark the address as checked", () => {
  const address = { url: "https://example.org/mcp", auth: "bearer" } as const;
  assert.match(
    addressLine({ ...address, state: "configured" }),
    /not checked yet/u
  );
  assert.match(addressLine({ ...address, state: "verified" }), /verified/u);
});

test("an offline console cannot queue a key for later creation", async () => {
  const client = fakeConsole(() => ({}), { state: "disconnected" });
  const registry = client.registry();
  registry.set(createMcpClient, { label: "Laptop" });
  await settled(registry, createMcpClient);
  assert.deepEqual(client.calls, []);
  assert.equal(registry.get(agentsNotice)?.failed, true);
  assert.match(registry.get(agentsNotice)?.text ?? "", /not connected/u);
});

test("an add the server refuses is said in the page's own words, naming the agent, and is not announced as done", async () => {
  const refusal = Schema.encodeSync(ServiceUnavailable)(
    unavailable("mcp-clients", say("mcp-clients.store-refused"))
  );
  const console = fakeConsole(() => {
    throw typedFailure("connect::mcp-clients::create", refusal);
  });
  const registry = console.registry();
  registry.set(createMcpClient, { label: "Laptop" });
  await settled(registry, createMcpClient);
  assert.deepEqual(registry.get(agentsNotice), {
    failed: true,
    text: "Couldn't add Laptop. The agent's key couldn't be kept on this server, so nothing was made. Try again.",
  });
  assert.equal(registry.get(announcement), null);
});

test("Revoke calls connect with the agent's id alone and says the agent stops; one already gone is said as such", async () => {
  let revoked = true;
  const console = fakeConsole(() => ({ revoked }));
  const registry = console.registry();
  registry.set(revokeMcpClient, { id: "laptop", label: "Laptop" });
  await settled(registry, revokeMcpClient);
  assert.deepEqual(console.calls, [
    { functionId: "connect::mcp-clients::revoke", payload: { id: "laptop" } },
  ]);
  assert.deepEqual(registry.get(agentsNotice), {
    failed: false,
    text: "Laptop's key is revoked. It stops working after the server checks access again. A request already being checked may still finish. Remove it from the coding tool's MCP settings too.",
  });
  revoked = false;
  registry.set(revokeMcpClient, { id: "laptop", label: "Laptop" });
  await settled(registry, revokeMcpClient);
  assert.deepEqual(registry.get(agentsNotice), {
    failed: false,
    text: "Laptop's key was already revoked.",
  });
});

test("a Revoke that fails says so, naming the agent, and one that then goes through replaces that sentence", async () => {
  let fail = true;
  const console = fakeConsole(() => {
    if (fail) {
      throw new Error("the bus dropped it");
    }
    return { revoked: true };
  });
  const registry = console.registry();
  registry.set(revokeMcpClient, { id: "laptop", label: "Laptop" });
  await settled(registry, revokeMcpClient);
  const failed = registry.get(agentsNotice);
  assert.equal(failed?.failed, true);
  assert.match(failed?.text ?? "", /^Couldn't revoke Laptop\. /u);
  // Nothing that travelled with the failure is said.
  assert.doesNotMatch(failed?.text ?? "", /bus dropped/u);
  fail = false;
  registry.set(revokeMcpClient, { id: "laptop", label: "Laptop" });
  await settled(registry, revokeMcpClient);
  assert.equal(registry.get(agentsNotice)?.failed, false);
});

test("Revoke asks once, by the agent's name, and revokes by its id only on yes", async () => {
  const asked: RevokeQuestion[] = [];
  const revoked: AgentRow[] = [];
  const keep = (each: AgentRow) => {
    revoked.push(each);
  };
  const agent = { id: "laptop", label: "Laptop" };
  const said = (answer: boolean) => async (question: RevokeQuestion) => {
    asked.push(question);
    return await Promise.resolve(answer);
  };
  assert.equal(await revokeAfterAsking(agent, said(false), keep), false);
  assert.equal(revoked.length, 0, "no revokes nothing");
  assert.equal(await revokeAfterAsking(agent, said(true), keep), true);
  assert.deepEqual(revoked, [{ id: "laptop", label: "Laptop" }]);
  const question = {
    confirmLabel: "Revoke",
    description:
      "It stops working after the server checks access again. A request already being checked may still finish. Remove it from the coding tool's MCP settings too. To restore access, create a new key and update those settings.",
    title: "Revoke Laptop?",
    tone: "danger",
  };
  assert.deepEqual(asked, [question, question], "asked once per press");
  assert.deepEqual(revokeAsk("Laptop"), question);
  assert.equal(
    agentRevoked("Laptop", true),
    "Laptop's key is revoked. It stops working after the server checks access again. A request already being checked may still finish. Remove it from the coding tool's MCP settings too."
  );
  assert.equal(
    agentRevoked("Laptop", false),
    "Laptop's key was already revoked."
  );
});

test("Add an agent takes the name trimmed, and with nothing typed says a name is needed", () => {
  assert.equal(nameOf("  Laptop "), "Laptop");
  assert.equal(nameOf(""), null);
  assert.equal(nameOf("   "), null);
  assert.equal(NAME_NEEDED, "Give this key a label first, such as laptop.");
});

test("a row says when its agent was added, with the year only when it is not this one, and nothing without a date", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  assert.equal(madeLine("2026-12-19T08:30:00.000Z", now), "Added 19 December");
  assert.equal(madeLine("2025-03-04T08:30:00.000Z", now), "Added 4 March 2025");
  assert.equal(madeLine(undefined, now), null);
  assert.equal(madeLine("not a date", now), null);
});
