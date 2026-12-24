// What an agent may call without approval is what changes nothing: every function
// iii-permissions.yaml lets through is marked readOnly on its contract, as approval-gate and the
// guard read it (an unmarked contract counts as a write). A refusal is declared as what it would
// be: the refusals of writes and sends are not readOnly, carry their onBehalf, tell the guard they
// write, and are left to approval with the route's write into storage.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

interface Marked {
  readonly id: string;
  readonly internal?: boolean;
  readonly onBehalf?: string;
  readonly readOnly?: boolean;
  readonly guarding?: {
    readonly facts: (input: { readonly account?: string }) => {
      readonly effect?: string;
    };
  };
}

const isContract = (value: unknown): value is Marked =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  value.id.startsWith("google-health::");

const all = Object.values<unknown>(contracts).filter(isContract);

const allowed = async () => {
  const text = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  return new Set(
    [...text.matchAll(/^ {2}- (?<id>google-health::\S+)$/gmu)].map(
      (match) => match.groups?.id ?? ""
    )
  );
};

test("every function agents may call without approval is marked readOnly", async () => {
  const open = await allowed();
  assert.ok(open.size > 20, "the permissions list the reads and refusals");
  for (const id of open) {
    const contract = all.find((each) => each.id === id);
    assert.ok(contract !== undefined, `${id} has a contract`);
    assert.equal(contract.readOnly, true, `${id} is marked readOnly`);
  }
});

/** The refusals of writes and sends, as each is declared; each refuses with NotOffered. */
const REFUSING = {
  deletes_for_good: ["account::delete", "data-points::delete"],
  nobody_else: [
    "changes::watch",
    "data-points::edit",
    "devices::set",
    "exercises::log",
    "export::start",
    "food::log",
    "goals::set",
    "measurements::log",
    "mindfulness::log",
    "moods::log",
    "ovulation-tests::log",
    "periods::log",
    "settings::set",
    "sleep::log",
    "symptoms::log",
    "time-zone::set",
    "water::log",
  ],
  sends: ["community::post", "friends::send", "sharing::set"],
} as const;

test("every refusing write and send is declared as one, not readOnly, and left to approval", async () => {
  const open = await allowed();
  const declared = Object.entries(REFUSING).flatMap(([mark, ids]) =>
    ids.map((id) => ({ id: `google-health::${id}`, mark }))
  );
  assert.equal(declared.length, 22);
  for (const { id, mark } of declared) {
    const contract = all.find((each) => each.id === id);
    assert.ok(contract !== undefined, `${id} has a contract`);
    assert.notEqual(contract.readOnly, true, `${id} is not readOnly`);
    assert.equal(contract.onBehalf, mark, `${id} is ${mark}`);
    assert.equal(
      contract.guarding?.facts({}).effect,
      "write",
      `${id} tells the guard it writes`
    );
    assert.ok(!open.has(id), `${id} is left to approval`);
  }
});

test("what is left to approval is the pull, the route, the describe lines and the refusing writes and sends", async () => {
  const open = await allowed();
  const left = all
    .filter((each) => !open.has(each.id))
    .map((each) => each.id)
    .toSorted();
  const refusing = Object.values(REFUSING)
    .flat()
    .map((id) => `google-health::${id}`);
  const describes = [...REFUSING.sends, ...REFUSING.deletes_for_good].map(
    (id) => `google-health::${id}::describe`
  );
  assert.deepEqual(
    left,
    [
      "google-health::health::pull",
      "google-health::exercises::route",
      ...refusing,
      ...describes,
    ].toSorted()
  );
  const route = all.find(
    (each) => each.id === "google-health::exercises::route"
  );
  assert.notEqual(route?.readOnly, true);
  assert.equal(route?.onBehalf, "nobody_else");
  for (const id of describes) {
    const describe = all.find((each) => each.id === id);
    assert.equal(describe?.readOnly, true, `${id} changes nothing`);
    assert.equal(describe?.internal, true, `${id} is approval-gate's`);
  }
});
