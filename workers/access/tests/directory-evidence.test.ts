import assert from "node:assert/strict";

import { test } from "vitest";

import { directoryEvidence } from "../src/keys.ts";
import type { State } from "../src/keys.ts";

test("directory evidence tracks the same contents and writer across observations", () => {
  const state: State = {
    revision: 1,
    credentials: [],
    counters: [],
    users: [
      { id: "one", active: true, externalId: "external", userName: "member" },
    ],
    groups: [],
  };
  const directoryInstance = {};
  const read = () =>
    directoryEvidence({ state: structuredClone(state), directoryInstance });
  const first = read();
  assert.equal(first.directoryRevision, 1);
  assert.match(first.directoryHistory, /^[a-f0-9]{64}$/u);
  state.counters.push({ owner: "one", minute: 42, count: 1 });
  assert.deepEqual(read(), first);
  state.users[0] = {
    id: "two",
    active: true,
    externalId: "external",
    userName: "member",
  };
  const changed = read();
  assert.notEqual(changed.directoryHistory, first.directoryHistory);
  assert.equal(changed.directoryRevision, first.directoryRevision);
  assert.notEqual(
    directoryEvidence({ state, directoryInstance: {} }).directoryHistory,
    changed.directoryHistory
  );
  state.revision += 1;
  assert.notEqual(read().directoryHistory, changed.directoryHistory);
  state.revision = -1;
  assert.throws(read);
});
