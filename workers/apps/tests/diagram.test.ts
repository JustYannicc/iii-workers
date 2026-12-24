// The diagrams, from an app as it is described.
import assert from "node:assert/strict";

import { test } from "vitest";

import { describe } from "../src/describe.ts";
import { appDiagram, diagramsOf } from "../src/diagram.ts";
import { indexOf } from "../src/lookup.ts";
import { snapshot } from "./snapshot.ts";

const index = indexOf(snapshot);
const known = (app: string) => {
  const described = describe(index, app);
  assert.ok(described, `${app} is an app`);
  return described;
};

test("an automation's diagram: its trigger, its steps, what they call, and where each may go", () => {
  const [flow] = diagramsOf(known("briefing"));
  assert.equal(flow?.title, "Writes and delivers the morning briefing");
  assert.deepEqual(
    flow.diagram.nodes.map(({ kind, title }) => [kind, title]),
    [
      ["trigger", "Every day at 06:30 (Chicago time)"],
      ["step", "Gather what was published"],
      ["call", "Greet"],
      ["step", "Wait for breakfast"],
      ["choice", "Read it aloud?"],
      ["end", "Delivered"],
      ["end", "Nothing"],
    ]
  );
  assert.deepEqual(
    flow.diagram.edges.map(({ from, label, to }) => [from, to, label]),
    [
      ["schedule:0:briefing::morning", "step:gather", undefined],
      ["step:gather", "step:wait", undefined],
      ["step:gather", "step:nothing", "if it fails"],
      ["step:gather", "call:gather:guestbook::greet", "uses"],
      ["step:wait", "step:ask", "at its time"],
      ["step:ask", "step:gather", undefined],
      ["step:ask", "step:delivered", undefined],
    ]
  );
});

test("every line of every diagram joins two nodes it has", () => {
  for (const app of index.workers.keys()) {
    for (const { diagram } of diagramsOf(known(app))) {
      const ids = new Set(diagram.nodes.map(({ id }) => id));
      assert.equal(ids.size, diagram.nodes.length, `${app}: ids are unique`);
      for (const { from, to } of diagram.edges) {
        assert.ok(ids.has(from) && ids.has(to), `${app}: ${from} to ${to}`);
      }
    }
  }
});

test("an app with many of a kind says how many more, in place of a wall of boxes", () => {
  const app = known("door");
  const [address] = app.starts.web_addresses;
  assert.ok(address);
  const many = appDiagram({
    ...app,
    starts: {
      ...app.starts,
      web_addresses: Array.from({ length: 9 }, (_, at) => ({
        ...address,
        path: `/door/${at}`,
      })),
    },
  });
  assert.equal(many.nodes.length, 7);
  assert.equal(many.nodes[5]?.title, "4 more web addresses");
});

test("an app that nothing starts and nobody reacts to has no diagram", () => {
  assert.deepEqual(diagramsOf(known("iii-telemetry")), []);
});
