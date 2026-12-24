// Which row of a diagram each node goes in: every line runs forward but the ones that close a
// cycle. No engine and no React here: it takes any nodes and lines.
import type { Diagram, DiagramEdge, DiagramNode } from "../../../src/shapes.ts";

/** A line between two nodes the diagram has; `back` when it returns to an earlier one. */
export interface Link {
  readonly from: string;
  readonly to: string;
  readonly label: string | undefined;
  readonly back: boolean;
}

export interface Layered {
  /** The nodes of each layer, in the order the diagram names them. */
  readonly layers: readonly (readonly DiagramNode[])[];
  readonly layerOf: ReadonlyMap<string, number>;
  readonly links: readonly Link[];
}

/** The lines worth drawing: both ends exist, no loop to itself, and one per pair of nodes. */
const drawable = ({ edges, nodes }: Diagram): readonly DiagramEdge[] => {
  const ids = new Set(nodes.map(({ id }) => id));
  const pairs = new Map<string, DiagramEdge>();
  for (const edge of edges) {
    if (edge.from !== edge.to && ids.has(edge.from) && ids.has(edge.to)) {
      const pair = JSON.stringify([edge.from, edge.to]);
      const same = pairs.get(pair);
      const labels = [same?.label, edge.label].filter(
        (label) => label !== undefined
      );
      pairs.set(
        pair,
        labels.length === 0
          ? edge
          : { ...edge, label: [...new Set(labels)].join(" or ") }
      );
    }
  }
  return [...pairs.values()];
};

const byStart = (edges: readonly DiagramEdge[]) => {
  const out = new Map<string, DiagramEdge[]>();
  for (const edge of edges) {
    const others = out.get(edge.from);
    if (others === undefined) {
      out.set(edge.from, [edge]);
    } else {
      others.push(edge);
    }
  }
  return out;
};

/**
 * The lines that return to a node still being followed, found without recursion so a long chain is
 * no deeper than a short one. Following starts at the nodes nothing leads to, in their order.
 */
const returning = (
  nodes: readonly DiagramNode[],
  edges: readonly DiagramEdge[]
): ReadonlySet<DiagramEdge> => {
  const out = byStart(edges);
  const led = new Set(edges.map(({ to }) => to));
  const state = new Map<string, "following" | "done">();
  const back = new Set<DiagramEdge>();
  const roots = [
    ...nodes.filter(({ id }) => !led.has(id)),
    ...nodes.filter(({ id }) => led.has(id)),
  ];
  for (const root of roots) {
    const path = state.has(root.id) ? [] : [{ at: 0, id: root.id }];
    while (path.length > 0) {
      const here = path.at(-1);
      if (here === undefined) {
        break;
      }
      state.set(here.id, "following");
      const edge = out.get(here.id)?.[here.at];
      here.at += 1;
      if (edge === undefined) {
        state.set(here.id, "done");
        path.pop();
      } else if (state.get(edge.to) === "following") {
        back.add(edge);
      } else if (!state.has(edge.to)) {
        path.push({ at: 0, id: edge.to });
      }
    }
  }
  return back;
};

/**
 * Nodes in layers, each after everything that leads to it, at most `most` in one: a layer that is
 * full passes the next node on, so a narrow screen gets more rows and not a wider one.
 */
export const layered = (
  diagram: Diagram,
  most = Number.POSITIVE_INFINITY
): Layered => {
  const edges = drawable(diagram);
  const back = returning(diagram.nodes, edges);
  const ahead = edges.filter((edge) => !back.has(edge));
  const out = byStart(ahead);
  const waiting = new Map(diagram.nodes.map(({ id }) => [id, 0]));
  for (const { to } of ahead) {
    waiting.set(to, (waiting.get(to) ?? 0) + 1);
  }
  const known = new Map(diagram.nodes.map((node) => [node.id, node]));
  const earliest = new Map<string, number>();
  const layerOf = new Map<string, number>();
  const layers: DiagramNode[][] = [];
  const ready = diagram.nodes.filter(({ id }) => waiting.get(id) === 0);
  // `ready` grows while it is read: a node joins once everything before it has its layer.
  for (const node of ready) {
    let layer = earliest.get(node.id) ?? 0;
    while ((layers[layer]?.length ?? 0) >= most) {
      layer += 1;
    }
    layers[layer] = [...(layers[layer] ?? []), node];
    layerOf.set(node.id, layer);
    for (const { to } of out.get(node.id) ?? []) {
      earliest.set(to, Math.max(earliest.get(to) ?? 0, layer + 1));
      const left = (waiting.get(to) ?? 0) - 1;
      waiting.set(to, left);
      const next = known.get(to);
      if (left === 0 && next !== undefined) {
        ready.push(next);
      }
    }
  }
  return {
    layerOf,
    layers,
    links: edges.map((edge) => ({
      back: back.has(edge),
      from: edge.from,
      label: edge.label,
      to: edge.to,
    })),
  };
};
