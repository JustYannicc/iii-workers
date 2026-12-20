// What the Health panel says, and where it is mounted. A withheld figure and one with no data read
// alike, as Unavailable, never as zero; incidents carry no times; the personal page mounts no team
// panel and reads nothing of the team pool.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { onTestFinished, test } from "vitest";

import type { ProviderView } from "../src/team/panels-contract.ts";
import { fixtureConsole } from "../ui/fixtures/client.ts";
import * as State from "../ui/src/state.ts";
import {
  incidentText,
  providerLines,
  UNAVAILABLE,
} from "../ui/src/team/health-words.ts";
import { pageFor } from "../ui/src/team/mount.ts";

const AT = Date.UTC(2026, 11, 14, 12, 0);
const UTC = { locale: "en-GB", timeZone: "UTC" };

const provider = (figures: Partial<ProviderView>): ProviderView => ({
  deficit: null,
  exactAt: null,
  exhaustionAt: null,
  healthy: 2,
  level: "ok",
  nextResetAt: AT,
  paid: 3,
  provider: "claude",
  unit: "tokens",
  ...figures,
});

test("a withheld figure and one with no data both read Unavailable, and a zero reads as zero", () => {
  const withheld = providerLines(provider({}), UTC);
  const noData = providerLines(
    provider({ nextResetAt: null, unit: null }),
    UTC
  );
  assert.deepEqual(
    [withheld.deficit, withheld.exhaustion, withheld.asOf],
    [UNAVAILABLE, UNAVAILABLE, null]
  );
  assert.deepEqual(
    [noData.deficit, noData.exhaustion, noData.nextReset],
    [UNAVAILABLE, UNAVAILABLE, UNAVAILABLE]
  );
  const zero = providerLines(
    provider({ deficit: 0, exactAt: AT, exhaustionAt: AT + 3_600_000 }),
    UTC
  );
  assert.equal(zero.deficit, "0 tokens");
  assert.notEqual(zero.exhaustion, UNAVAILABLE);
});

test("exact figures show how old they are, and the level and counts always show", () => {
  const lines = providerLines(
    provider({
      deficit: 1250.5,
      exactAt: AT - 15 * 60_000,
      exhaustionAt: AT + 3_600_000,
      level: "tight",
    }),
    UTC
  );
  assert.equal(lines.asOf, "as of Mon 11:45");
  assert.equal(lines.exhaustion, "Mon 13:00");
  assert.equal(lines.nextReset, "Mon 12:00");
  assert.deepEqual(lines.level, { label: "Tight", tone: "warn" });
  assert.equal(lines.accounts, "2 healthy · 3 paid");
});

test("an incident names what and where, and no time", () => {
  assert.equal(
    incidentText({
      kind: "heartbeat",
      openedAt: null,
      provider: "claude",
      severity: "warning",
      updatedAt: null,
    }),
    "No heartbeat · Claude"
  );
});

test("only a gateway reporting a team mode mounts the team panels", () => {
  assert.equal(pageFor(AsyncResult.success({ mode: "personal" })), "personal");
  assert.equal(pageFor(AsyncResult.success({ mode: "team" })), "team");
  assert.equal(pageFor(AsyncResult.initial(true)), "checking");
  assert.equal(pageFor(AsyncResult.fail(new Error("unread"))), "checking");
});

test("the personal page reads nothing of the team pool", async () => {
  const console = fixtureConsole();
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(State.mode);
  const mode = await Effect.runPromise(
    AtomRegistry.getResult(registry, State.mode)
  );
  assert.equal(pageFor(AsyncResult.success(mode)), "personal");
  // What the personal page reads when it mounts.
  registry.mount(State.accounts);
  registry.mount(State.balance);
  registry.mount(State.history);
  await Effect.runPromise(AtomRegistry.getResult(registry, State.accounts));
  await Effect.runPromise(AtomRegistry.getResult(registry, State.balance));
  await Effect.runPromise(AtomRegistry.getResult(registry, State.history));
  const read = console.calls.map((call) => call.functionId);
  assert.ok(read.length > 1, read.join(", "));
  assert.deepEqual(
    read.filter((id) => id.startsWith("gateway::team::")),
    []
  );
});
