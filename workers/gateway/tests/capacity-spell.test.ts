import assert from "node:assert/strict";

import { test } from "vitest";

import type { KnownUse } from "../src/capacity-quota.ts";
import { spellAt } from "../src/capacity-spell.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

const use = (index: string, used?: number, resets = 48): KnownUse => ({
  index,
  resetsAt: at(resets),
  ...(used !== undefined && { used }),
});

const soon = (hours: number) => ({ at: NOW + hours * HOUR, usedUp: false });
const gone = (hours: number) => ({ at: NOW + hours * HOUR, usedUp: true });
type End = ReturnType<typeof soon> | undefined;
type Told = NonNullable<Parameters<typeof spellAt>[0]>;

/** A look `hours` from now, at a spell or at none. */
const look = (
  before: Told | undefined,
  id: string,
  hours: number,
  dry: End,
  accounts: readonly KnownUse[],
  limit: "long" | "session" = "long"
) => spellAt(before, { accounts, dry, limit, now: NOW + hours * HOUR }, id);

/** A spell of these accounts that began now, and that the queue has the notice of. */
const told = (dry: End, ...accounts: KnownUse[]): Told => {
  const spell = look(undefined, "first", 0, dry, accounts);
  assert.ok(spell !== undefined);
  return { ...spell, told: true };
};

const idOf = (before: Told, hours: number, dry: End, ...accounts: KnownUse[]) =>
  look(before, "second", hours, dry, accounts)?.deliveryId;

test("a renewal is news though most of it is used again by the first look", () => {
  const before = told(gone(0), use("a", 100));
  assert.equal(idOf(before, 1, gone(1), use("a", 100)), "first");
  assert.equal(idOf(before, 100, soon(101), use("a", 55, 216)), "second");
});

test("a renewal that the forecast counted is no news, a used reset or a later renewal is", () => {
  const before = told(soon(5), use("a", 90, 2), use("b", 60));
  const renewed = [use("a", 5, 170), use("b", 80)];
  assert.equal(idOf(before, 2.2, soon(9), ...renewed), "first");
  // Read by nobody since it renewed, it has no reset.
  assert.equal(
    idOf(before, 2.2, soon(9), { index: "a", used: 0 }, use("b", 80)),
    "first"
  );
  // Before its time: somebody used a reset.
  assert.equal(idOf(before, 1, soon(9), ...renewed), "second");
  assert.equal(
    idOf(before, 49, soon(55), use("a", 90, 2), use("b", 5, 216)),
    "second"
  );
});

test("after a renewal that was counted, using that account's next window is no quota coming back", () => {
  const before = told(soon(5), use("a", 90, 2), use("b", 60));
  const after = look(before, "second", 2.2, soon(9), [
    use("a", 5, 170),
    use("b", 80),
  ]);
  assert.ok(after !== undefined);
  assert.equal(
    look(after, "third", 3, soon(9), [use("a", 20, 170), use("b", 85)])
      ?.deliveryId,
    "first"
  );
});

test("a few points that came back end nothing", () => {
  const before = told(gone(0), use("a", 100), use("b", 100));
  assert.equal(idOf(before, 1, soon(4), use("a", 90), use("b", 100)), "first");
});

test("an account nobody has read since gives nothing back, and one read later is a new one", () => {
  const before = told(gone(0), use("a", 100));
  const spell = look(before, "second", 0.2, undefined, [
    use("a", 100),
    { index: "c" },
  ]);
  assert.equal(spell?.deliveryId, "first");
  assert.equal(
    look(spell, "second", 0.5, undefined, [use("a", 100), use("c", 0)]),
    undefined
  );
});

test("an account that was left out and is listed again gives nothing back before it is read", () => {
  const before = told(gone(0), use("a", 100));
  const old = { ...use("b", 30), isOld: true as const };
  const spell = look(before, "second", 0.5, undefined, [use("a", 100), old]);
  assert.equal(spell?.deliveryId, "first");
  assert.ok(spell !== undefined);
  assert.equal(idOf(spell, 1, gone(1), use("a", 100)), "first");
  assert.equal(
    look(spell, "second", 1, undefined, [use("a", 100), use("b", 31)]),
    undefined
  );
});

test("of the five hours most has to come back, since their accounts renew all day", () => {
  const names = ["a", "b", "c", "d"];
  const before = told(gone(0), ...names.map((name) => use(name, 100, 1)));
  const renewed = (count: number) =>
    look(
      before,
      "second",
      2,
      soon(3.5),
      names.map((name, index) =>
        index < count ? use(name, 5, 6) : use(name, 100, 3)
      ),
      "session"
    )?.deliveryId;
  assert.equal(renewed(1), "first");
  assert.equal(renewed(2), "first");
  assert.equal(renewed(3), "second");
});

test("what came back of one account still counts when the next one's comes", () => {
  const before = told(gone(0), use("a", 100, 1), use("b", 100, 3));
  const first = look(
    before,
    "second",
    1.2,
    soon(2),
    [use("a", 5, 6), use("b", 100, 3)],
    "session"
  );
  assert.equal(first?.deliveryId, "first");
  const next = [use("a", 80, 6), use("b", 0, 8)];
  assert.equal(
    look(first, "second", 3.2, soon(5), next, "session")?.deliveryId,
    "second"
  );
});

test("an end that came as told is not told again, however long it lasts", () => {
  const before = told(soon(2), use("a", 40));
  const end = look(before, "second", 2.3, gone(2.3), [use("a", 100)]);
  assert.equal(end?.deliveryId, "first");
  assert.ok(end !== undefined);
  assert.equal(idOf(end, 9, gone(9), use("a", 100)), "first");
});

test("an end that came far from the forecast is told, once", () => {
  for (const hours of [2, 30]) {
    const before = told(soon(5), use("a", 40));
    assert.equal(idOf(before, 1, soon(hours), use("a", 60)), "first");
    const end = look(before, "second", hours, gone(hours), [use("a", 100)]);
    assert.ok(end !== undefined);
    assert.equal(end.deliveryId, "second");
    assert.equal(end.told, false);
    assert.equal(
      look({ ...end, told: true }, "third", 40, gone(40), [use("a", 100)])
        ?.deliveryId,
      "second"
    );
  }
});
