import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { audioTarget, locate, onChanged, status, where } from "../src/index.ts";

const nowMs = 100_000;
const policy = {
  ambiguityMs: 500,
  maxInputAgeMs: 30_000,
  maxSampleAgeMs: 5000,
  shareDevice: true,
};
const source = (namespace: string, lastHumanInputMs: number | null) => ({
  namespace,
  online: true,
  snapshot: {
    atHome: null,
    lastAgentInputMs: null,
    lastHumanInputMs,
    observedAtMs: nowMs,
  },
});
const desk = source("desk", 99_000);
const tablet = source("tablet", 98_000);
const unknownDevice = { device: null, state: "unknown" };
const activeDesk = { device: "desk", state: "active" };
const answer = (...sources: Schema.Json[]) => {
  const found = locate({ nowMs, policy, sources });
  assert.ok(Schema.is(where.output)(found));
  return found;
};

test("presence events carry only a namespaced revision, even if a snapshot is supplied", () => {
  const revision = { event_id: "desk/12" };
  for (const notice of [onChanged.input, onChanged.output]) {
    assert.deepEqual(
      Schema.decodeUnknownSync(notice)({ ...revision, ...desk.snapshot }),
      revision
    );
    assert.equal(
      Schema.decodeUnknownOption(notice)(desk.snapshot)._tag,
      "None"
    );
    assert.equal(
      Schema.decodeUnknownOption(notice)({ event_id: "at-home" })._tag,
      "None"
    );
  }
});

test("deduplication keeps the same revision on two devices and drops a retry", () => {
  const decode = Schema.decodeUnknownSync(onChanged.output);
  const revisions = ["desk/12", "tablet/12", "desk/12", "desk/13"];
  const ids = revisions.map((event_id) => decode({ event_id }).event_id);
  assert.deepEqual([...new Set(ids)], ["desk/12", "tablet/12", "desk/13"]);
  for (const event_id of [
    "12",
    "/12",
    "desk/0",
    "desk/012",
    "desk/12/1",
    "desk/",
  ]) {
    assert.equal(Schema.is(onChanged.input)({ event_id }), false);
  }
});

test("the device and hub reads accept no observations from their caller", () => {
  assert.equal(status.id, "presence::status");
  assert.equal(onChanged.id, "presence::on-changed");
  assert.equal(where.id, "presence::where");
  assert.ok(Schema.is(status.output)(desk.snapshot));
  assert.equal(where.readOnly, true);
  assert.equal(onChanged.private, true);
  for (const input of [where.input, status.input]) {
    const parse = Schema.decodeUnknownOption(input);
    assert.equal(parse({})._tag, "Some");
    for (const invalid of [
      { sources: [desk] },
      { shareDevice: true },
      [],
      null,
      "desk",
    ]) {
      assert.equal(parse(invalid)._tag, "None");
    }
  }
});

test("only human activity selects a device, regardless of arrival order or a later agent event", () => {
  const agent = {
    ...tablet,
    snapshot: { ...tablet.snapshot, atHome: true, lastAgentInputMs: nowMs },
  };
  assert.deepEqual(answer(desk, agent), activeDesk);
  assert.deepEqual(answer(agent, desk), activeDesk);
  assert.deepEqual(
    answer({
      ...agent,
      snapshot: { ...agent.snapshot, lastHumanInputMs: null },
    }),
    unknownDevice
  );
});

test("online, at home, absent and offline are not evidence of a person using a device", () => {
  assert.deepEqual(answer(), unknownDevice);
  assert.deepEqual(answer({ ...desk, online: false }), unknownDevice);
  assert.deepEqual(answer({ ...desk, snapshot: null }), unknownDevice);
  assert.deepEqual(
    answer({
      ...desk,
      snapshot: { ...desk.snapshot, lastHumanInputMs: null, atHome: true },
    }),
    unknownDevice
  );
});

test("both age limits are inclusive and a heartbeat does not renew old input", () => {
  const edge = source("desk", nowMs - policy.maxInputAgeMs);
  const old = (age: number) => ({
    ...edge,
    snapshot: { ...edge.snapshot, observedAtMs: nowMs - age },
  });
  assert.deepEqual(answer(old(5000)), activeDesk);
  assert.deepEqual(answer(old(5001)), unknownDevice);
  assert.deepEqual(answer(source("desk", 69_999)), unknownDevice);
});

test("ties and near ties never choose a device by ordering", () => {
  for (const at of [99_000, 98_500]) {
    const other = source("tablet", at);
    for (const batch of [
      [desk, other],
      [other, desk],
    ]) {
      const result = answer(...batch);
      assert.deepEqual(result, { device: null, state: "ambiguous" });
      assert.equal(audioTarget(result, ["desk", "tablet"]), null);
    }
  }
  assert.deepEqual(answer(desk, source("tablet", 98_499)), activeDesk);
});

test("hidden presence has the same answer as no observations, even for a tie", () => {
  for (const sources of [[desk], [desk, source("tablet", 99_000)]]) {
    const hidden = locate({
      nowMs,
      policy: { ...policy, shareDevice: false },
      sources,
    });
    assert.deepEqual(hidden, answer());
    assert.equal(audioTarget(hidden, ["desk"]), null);
  }
  assert.deepEqual(locate({ nowMs, sources: [desk] }), unknownDevice);
});

test("reject ambiguous identity, future or inconsistent clocks and unexpected snapshot fields", () => {
  assert.deepEqual(answer(desk, desk), unknownDevice);
  for (const patch of [
    { observedAtMs: nowMs + 1 },
    { observedAtMs: 98_999 },
    { lastAgentInputMs: nowMs + 1 },
    { lastHumanInputMs: -1 },
    { namespace: "other" },
    { inputText: "fixture" },
  ]) {
    assert.deepEqual(
      answer({ ...desk, snapshot: { ...desk.snapshot, ...patch } }),
      unknownDevice
    );
  }
  assert.deepEqual(
    locate({ nowMs, policy: { ...policy, ambiguityMs: -1 }, sources: [desk] }),
    unknownDevice
  );
});

test("playback only suggests the exact active namespace when it offers audio", () => {
  const result = answer(desk, tablet);
  assert.deepEqual(audioTarget(result, ["tablet", "desk"]), {
    function: "audio::play",
    namespace: "desk",
  });
  assert.equal(audioTarget(result, ["tablet"]), null);
});

test("a fresh agent event never refreshes expired human input", () => {
  const stale = source("desk", nowMs - policy.maxInputAgeMs - 1);
  const automated = {
    ...stale,
    snapshot: { ...stale.snapshot, lastAgentInputMs: nowMs },
  };
  assert.deepEqual(answer(automated), unknownDevice);
  assert.deepEqual(answer(automated, tablet), {
    device: "tablet",
    state: "active",
  });
});

test("where only names an active device and never returns the underlying readings", () => {
  const valid = Schema.is(where.output);
  assert.equal(valid({ device: "desk", state: "unknown" }), false);
  assert.equal(valid({ device: null, state: "active" }), false);
  assert.deepEqual(
    answer({ ...desk, snapshot: { ...desk.snapshot, atHome: false } }),
    activeDesk
  );
});
