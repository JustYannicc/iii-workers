// Where each node and line of a diagram goes. Layers run left to right where they fit, top to
// bottom where they do not. A line that passes a layer gets a lane of its own through it, so it
// never runs under a box. No engine and no React here.
import type { Diagram, DiagramNode } from "../../../src/shapes.ts";
import { layered } from "./layers.ts";
import type { Layered, Link } from "./layers.ts";

export type Direction = "right" | "down";

interface Point {
  readonly x: number;
  readonly y: number;
}
export interface PlacedNode extends Point {
  readonly node: DiagramNode;
}
export interface PlacedLine extends Link {
  /** An SVG path. */
  readonly path: string;
  /** Where the line's words go. */
  readonly middle: Point;
}
export interface Layout {
  readonly direction: Direction;
  readonly width: number;
  readonly height: number;
  readonly nodeWidth: number;
  readonly nodeHeight: number;
  /** Layer by layer, so reading them in order follows the lines. */
  readonly nodes: readonly PlacedNode[];
  readonly lines: readonly PlacedLine[];
}

const NODE_HEIGHT = 92;
/** Room between two layers, for the lines and their words. */
const BETWEEN = { down: 44, right: 64 } as const;
/** Room between two nodes of one layer. */
const BESIDE = 16;
/** The width of a passing line's lane, and the room beside it. */
const LANE = 6;
const BESIDE_LANE = 8;
/** Room around the whole, for a focus ring. */
const EDGE = 6;
/** How far a line that returns stands beside the one that goes. */
const ASIDE = 14;

/** Something that takes room across a layer: a node, or the lane of a line passing it. */
interface Slot {
  readonly key: string;
  readonly size: number;
  /** What it is joined to in the layers beside. */
  readonly beside: Set<string>;
  centre: number;
}

const nodeKey = (id: string) => `node:${id}`;

/**
 * The lane a line takes: one line's own when it has words, else shared with the others to the same
 * node, or from it, whichever are more, so six lines to one app pass as one.
 */
const laneOf = (link: Link, count: ReadonlyMap<string, number>) => {
  if (link.label !== undefined || link.back) {
    return `line:${JSON.stringify([link.from, link.to])}`;
  }
  const to = count.get(`to:${link.to}`) ?? 0;
  const from = count.get(`from:${link.from}`) ?? 0;
  return to >= from ? `to:${link.to}` : `from:${link.from}`;
};

const countEnds = (links: readonly Link[]) => {
  const count = new Map<string, number>();
  for (const { from, to } of links) {
    for (const end of [`from:${from}`, `to:${to}`]) {
      count.set(end, (count.get(end) ?? 0) + 1);
    }
  }
  return count;
};

/** Every layer's slots, and the slots each line goes through from its first layer to its last. */
const slotsOf = ({ layerOf, layers, links }: Layered, size: number) => {
  const rows = layers.map(
    (nodes) =>
      new Map(
        nodes.map(({ id }): [string, Slot] => [
          nodeKey(id),
          { beside: new Set(), centre: 0, key: nodeKey(id), size },
        ])
      )
  );
  const count = countEnds(links);
  const ways = links.map((link) => {
    const start = layerOf.get(link.from) ?? 0;
    const end = layerOf.get(link.to) ?? 0;
    const [first, last] = start <= end ? [start, end] : [end, start];
    const [begin, finish] =
      start <= end ? [link.from, link.to] : [link.to, link.from];
    const lane = laneOf(link, count);
    const way: { readonly layer: number; readonly slot: Slot }[] = [];
    const ends = new Map([
      [first, nodeKey(begin)],
      [last, nodeKey(finish)],
    ]);
    for (let layer = first; layer <= last; layer += 1) {
      const key = ends.get(layer) ?? lane;
      const slot = rows[layer]?.get(key) ?? {
        beside: new Set<string>(),
        centre: 0,
        key,
        size: LANE,
      };
      rows[layer]?.set(key, slot);
      const before = way.at(-1);
      if (before !== undefined) {
        slot.beside.add(before.slot.key);
        before.slot.beside.add(key);
      }
      way.push({ layer, slot });
    }
    return { link, way };
  });
  return { rows: rows.map((row) => [...row.values()]), ways };
};

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const apart = (a: Slot, b: Slot) =>
  (a.size + b.size) / 2 +
  (a.size === LANE || b.size === LANE ? BESIDE_LANE : BESIDE);

/** Puts a row's slots side by side as near as they can be to where each wants to be. */
const settle = (row: readonly Slot[], wanted: readonly number[]) => {
  const right: number[] = [];
  for (const [at, slot] of row.entries()) {
    const before = row[at - 1];
    const least =
      before === undefined
        ? Number.NEGATIVE_INFINITY
        : (right[at - 1] ?? 0) + apart(before, slot);
    right[at] = Math.max(wanted[at] ?? 0, least);
  }
  const left: number[] = [];
  for (const [at, slot] of [...row.entries()].toReversed()) {
    const after = row[at + 1];
    const most =
      after === undefined
        ? Number.POSITIVE_INFINITY
        : (left[at + 1] ?? 0) - apart(slot, after);
    left[at] = Math.min(wanted[at] ?? 0, most);
  }
  // Both keep the slots apart, so half way between them does too.
  for (const [at, slot] of row.entries()) {
    slot.centre = ((right[at] ?? 0) + (left[at] ?? 0)) / 2;
  }
};

const SWEEPS = 6;

/** Orders each row by what its slots are joined to, then lines them up with it. */
const arrange = (rows: Slot[][]) => {
  const centres = (row: readonly Slot[] | undefined) =>
    new Map((row ?? []).map(({ centre, key }) => [key, centre]));
  for (const row of rows) {
    settle(
      row,
      row.map((_, at) => at)
    );
  }
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    const forward = sweep % 2 === 0;
    const order = forward ? rows : rows.toReversed();
    for (const [at, row] of order.entries()) {
      const near = centres(order[at - 1]);
      const wanted = new Map(
        row.map((slot) => {
          const joined = [...slot.beside].flatMap((key) => near.get(key) ?? []);
          return [slot, joined.length === 0 ? slot.centre : mean(joined)];
        })
      );
      const by = (slot: Slot) => wanted.get(slot) ?? 0;
      // The last sweeps only line up: an order that keeps changing would never settle.
      if (sweep < SWEEPS - 2) {
        row.sort((a, b) => by(a) - by(b));
      }
      settle(row, row.map(by));
    }
  }
};

const round = (value: number) => Math.round(value * 10) / 10;

/** A smooth line through points given as [along, across], in the diagram's direction. */
const pathOf = (
  points: readonly (readonly [number, number])[],
  direction: Direction
) => {
  const text = (along: number, across: number) =>
    direction === "right"
      ? `${round(along)} ${round(across)}`
      : `${round(across)} ${round(along)}`;
  const [first = [0, 0], ...rest] = points;
  let [along, across] = first;
  let path = `M${text(along, across)}`;
  for (const [nextAlong, nextAcross] of rest) {
    const half = (along + nextAlong) / 2;
    path +=
      across === nextAcross
        ? `L${text(nextAlong, nextAcross)}`
        : `C${text(half, across)} ${text(half, nextAcross)} ${text(nextAlong, nextAcross)}`;
    along = nextAlong;
    across = nextAcross;
  }
  return path;
};

export interface LayoutOptions {
  readonly direction: Direction;
  readonly nodeWidth: number;
  /** The most nodes side by side; no limit when absent. */
  readonly most?: number | undefined;
}

/** Lay `diagram` out in one direction at one node width. */
export const layout = (
  diagram: Diagram,
  { direction, most, nodeWidth }: LayoutOptions
): Layout => {
  const placed = layered(diagram, most);
  const isRight = direction === "right";
  const across = isRight ? NODE_HEIGHT : nodeWidth;
  const along = isRight ? nodeWidth : NODE_HEIGHT;
  const { rows, ways } = slotsOf(placed, across);
  arrange(rows);
  const slots = rows.flat();
  const least = Math.min(
    ...slots.map(({ centre, size }) => centre - size / 2),
    Number.POSITIVE_INFINITY
  );
  const start = Number.isFinite(least) ? least : 0;
  const greatest = Math.max(
    start,
    ...slots.map(({ centre, size }) => centre + size / 2)
  );
  const topOf = (layer: number) => EDGE + layer * (along + BETWEEN[direction]);
  const at = (slot: Slot) => slot.centre - start + EDGE;
  const lines = ways.map(({ link, way }): PlacedLine => {
    const aside = link.back ? ASIDE : 0;
    const points = way.flatMap(({ layer, slot }, position) => {
      const top = topOf(layer);
      const side = at(slot) + (slot.size === LANE ? 0 : aside);
      const enter = [top, side] as const;
      const leave = [top + along, side] as const;
      if (position === 0) {
        return [leave];
      }
      return position === way.length - 1 ? [enter] : [enter, leave];
    });
    const [[a1, c1] = [0, 0], [a2, c2] = [0, 0]] = points;
    // Nearer where it goes: lines that leave one node together are apart by then.
    const middle = {
      across: c1 + (c2 - c1) * 0.75,
      along: a1 + (a2 - a1) * 0.6,
    };
    return {
      ...link,
      middle: isRight
        ? { x: round(middle.along), y: round(middle.across) }
        : { x: round(middle.across), y: round(middle.along) },
      // Drawn from where it starts, so its arrow points where it goes.
      path: pathOf(link.back ? points.toReversed() : points, direction),
    };
  });
  const nodes = placed.layers.flatMap((row, layer) => {
    const centres = new Map(
      (rows[layer] ?? []).map((slot) => [slot.key, at(slot)])
    );
    return row
      .map((node): PlacedNode => {
        const side = round((centres.get(nodeKey(node.id)) ?? 0) - across / 2);
        const top = topOf(layer);
        return isRight ? { node, x: top, y: side } : { node, x: side, y: top };
      })
      .toSorted((a, b) => (isRight ? a.y - b.y : a.x - b.x));
  });
  const length =
    placed.layers.length === 0
      ? 0
      : topOf(placed.layers.length - 1) + along + EDGE;
  const breadth = greatest - start + 2 * EDGE;
  return {
    direction,
    height: Math.ceil(isRight ? breadth : length),
    lines,
    nodeHeight: NODE_HEIGHT,
    nodeWidth,
    nodes,
    width: Math.ceil(isRight ? length : breadth),
  };
};

const WIDE = 188;
const WIDEST = 280;
const STEP = 13;
const NARROWEST = 136;

/**
 * The layout for a screen `width` wide: left to right where all of it fits, else top to bottom with
 * as many nodes side by side as do, each as wide as the screen lets it be.
 */
export const fit = (diagram: Diagram, width: number): Layout => {
  const right = layout(diagram, { direction: "right", nodeWidth: WIDE });
  if (right.width <= width) {
    return right;
  }
  const beside = Math.floor((width - 2 * EDGE + BESIDE) / (NARROWEST + BESIDE));
  let narrowest = right;
  for (let most = Math.max(1, beside); most > 0; most -= 1) {
    // One to a row may be wider, for lines of text that need fewer rows.
    const widest = most === 1 ? WIDEST : WIDE;
    for (let nodeWidth = widest; nodeWidth >= NARROWEST; nodeWidth -= STEP) {
      narrowest = layout(diagram, { direction: "down", most, nodeWidth });
      if (narrowest.width <= width) {
        return narrowest;
      }
    }
  }
  // Too many lines pass each other for any width: the page scrolls it sideways.
  return narrowest;
};
