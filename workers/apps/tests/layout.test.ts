// The diagram's layout: nothing overlaps, lines run forward, and cycles and odd input are drawn.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { Diagram } from "../src/shapes.ts";
import { layered } from "../ui/src/diagram/layers.ts";
import { fit, layout } from "../ui/src/diagram/layout.ts";
import type { Layout } from "../ui/src/diagram/layout.ts";

/** `a>b:words` lines as a diagram, its nodes in the order they are first named. */
const drawn = (...lines: readonly string[]): Diagram => {
  const edges = lines.map((line) => {
    const [ends = "", label] = line.split(":");
    const [from = "", to = ""] = ends.split(">");
    return label === undefined ? { from, to } : { from, label, to };
  });
  const ids = new Set(edges.flatMap(({ from, to }) => [from, to]));
  return {
    edges,
    nodes: [...ids].map((id) => ({ id, kind: "step", title: id })),
  };
};

const apart = ({ nodeHeight, nodes, nodeWidth }: Layout) =>
  nodes.every((a, at) =>
    nodes
      .slice(at + 1)
      .every(
        (b) =>
          Math.abs(a.x - b.x) >= nodeWidth || Math.abs(a.y - b.y) >= nodeHeight
      )
  );

const inside = ({ height, nodeHeight, nodes, nodeWidth, width }: Layout) =>
  nodes.every(
    ({ x, y }) =>
      x >= 0 && y >= 0 && x + nodeWidth <= width && y + nodeHeight <= height
  );

const rows = (diagram: Diagram, most?: number) =>
  layered(diagram, most).layers.map((nodes) =>
    nodes.map(({ id }) => id).join(" ")
  );

// A loop over items inside a longer chain, as an automation's "each" step draws one.
const each = drawn(
  "start>each",
  "each>check:each item",
  "check>save:yes",
  "check>each:next item",
  "save>each:next item",
  "each>tell:all done",
  "tell>end"
);
const many = drawn(
  ...["a", "b", "c", "d", "e", "f"].map((id) => `${id}>app`),
  ...["u", "v", "w"].map((id) => `app>${id}`)
);

test("each node comes after everything that leads to it", () => {
  assert.deepEqual(rows(drawn("a>b", "b>c", "a>c", "c>d")), [
    "a",
    "b",
    "c",
    "d",
  ]);
});

test("a cycle keeps its order, and only the lines that return are marked", () => {
  assert.deepEqual(rows(each), ["start", "each", "check tell", "save end"]);
  assert.deepEqual(
    layered(each)
      .links.filter(({ back }) => back)
      .map(({ from, to }) => `${from}>${to}`),
    ["check>each", "save>each"]
  );
  // Nothing leads into a ring from outside: it is still drawn, whole.
  assert.deepEqual(rows(drawn("a>b", "b>c", "c>a")), ["a", "b", "c"]);
});

test("a narrow screen gets more rows, not wider ones", () => {
  assert.deepEqual(rows(many, 2), ["a b", "c d", "e f", "app", "u v", "w"]);
});

test("a line to a node that is not there, to itself, or drawn twice", () => {
  const diagram = drawn("a>b:yes", "a>b:no", "a>a");
  const { links } = layered({
    ...diagram,
    edges: [...diagram.edges, { from: "a", to: "gone" }],
  });
  assert.deepEqual(links, [
    { back: false, from: "a", label: "yes or no", to: "b" },
  ]);
});

test("no box covers another or leaves the picture, at any width", () => {
  for (const diagram of [
    each,
    many,
    drawn("a>b"),
    drawn("a>b", "a>d", "b>c", "c>d"),
  ]) {
    for (const width of [300, 358, 480, 760, 1100, 2000]) {
      const placed = fit(diagram, width);
      assert.equal(placed.nodes.length, diagram.nodes.length);
      assert.ok(apart(placed), `boxes overlap at ${width}`);
      assert.ok(inside(placed), `a box is outside at ${width}`);
    }
  }
});

test("left to right where it fits, top to bottom on a phone, never wider than it", () => {
  assert.equal(fit(many, 1100).direction, "right");
  for (const diagram of [each, many]) {
    const phone = fit(diagram, 358);
    assert.equal(phone.direction, "down");
    assert.ok(phone.width <= 358, `${phone.width} on a phone`);
  }
});

test("a straight chain is a straight line", () => {
  const { nodes } = layout(drawn("a>b", "b>c", "c>d"), {
    direction: "right",
    nodeWidth: 180,
  });
  assert.equal(new Set(nodes.map(({ y }) => y)).size, 1);
});

test("a diagram of nothing, and one of two hundred steps", () => {
  assert.deepEqual(fit({ edges: [], nodes: [] }, 400).nodes, []);
  const chain = drawn(
    ...Array.from({ length: 200 }, (_, at) => `s${at}>s${at + 1}`)
  );
  assert.equal(fit(chain, 400).nodes.length, 201);
});
