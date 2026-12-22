// The coding agents page's words and its one write (ui/src/state.ts) over an in-memory console
// client: a Revoke calls connect's own function with exactly what was asked and says what it did,
// out loud and on the page; Revoke of an agent already gone says so; Revoke asks once and acts only
// on yes; why no key can be made; and each row says when the agent was added.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import {
  addressLine,
  agentRevoked,
  limitLine,
  madeLine,
  noKeyLine,
  revokeAfterAsking,
  revokeAsk,
} from "../ui/src/agents.ts";
import type { AgentRow, RevokeQuestion } from "../ui/src/agents.ts";
import { agentsNotice, revokeMcpClient } from "../ui/src/state.ts";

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

test("only a separate verification could mark the address as checked", () => {
  const address = { url: "https://example.org/mcp", auth: "bearer" } as const;
  assert.match(
    addressLine({ ...address, state: "configured" }),
    /not checked yet/u
  );
  assert.match(addressLine({ ...address, state: "verified" }), /verified/u);
});

test("the page says why no key can be made, and nothing when one can", () => {
  assert.match(noKeyLine() ?? "", /until iii is updated/u);
  assert.match(
    noKeyLine({ state: "unavailable", why: "no_tailnet" }) ?? "",
    /no tailnet address/u
  );
  assert.match(
    noKeyLine({ state: "unavailable", why: "no_login" }) ?? "",
    /names nobody/u
  );
  assert.equal(
    noKeyLine({ state: "open", url: "https://connect.example.org/" }),
    null
  );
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

test("a row says when its agent was added, with the year only when it is not this one, and nothing without a date", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  assert.equal(madeLine("2026-12-19T08:30:00.000Z", now), "Added 19 December");
  assert.equal(madeLine("2025-03-04T08:30:00.000Z", now), "Added 4 March 2025");
  assert.equal(madeLine(undefined, now), null);
  assert.equal(madeLine("not a date", now), null);
});

test("a row says what its agent may use", () => {
  assert.match(limitLine(undefined), /everything/u);
  assert.equal(limitLine(["a::b"]), "Can use only a::b");
  assert.equal(
    limitLine(["a::b", "a::c", "a::d", "a::e"]),
    "Can use only a::b, a::c, a::d and 1 more"
  );
});
