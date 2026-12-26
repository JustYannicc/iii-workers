// A diagram on the page: its nodes as cards on an SVG of the lines between them. The cards are a
// list in reading order, each a button that says in words where it leads, so the diagram reads and
// works without the picture. It knows nothing of iii: any `Diagram` draws.
import { Button } from "console-blocks/ui/button";
import {
  Bell,
  Box,
  CircleDot,
  CircleUser,
  Flag,
  LogOut,
  Plug,
  Route,
  Split,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useId, useMemo, useState } from "react";

import type { Diagram, DiagramNode, NodeKind } from "../../../src/shapes.ts";
import { fit } from "./layout.ts";
import type { PlacedLine } from "./layout.ts";

const KINDS: Readonly<
  Record<NodeKind, { readonly icon: LucideIcon; readonly word: string }>
> = {
  account: { icon: CircleUser, word: "Account" },
  app: { icon: Box, word: "App" },
  call: { icon: Plug, word: "Uses" },
  choice: { icon: Split, word: "Choice" },
  end: { icon: Flag, word: "End" },
  exit: { icon: LogOut, word: "Leaves here" },
  reacts: { icon: Bell, word: "Reacts" },
  route: { icon: Route, word: "Route" },
  step: { icon: CircleDot, word: "Step" },
  trigger: { icon: Zap, word: "Starts it" },
};

/** Before the page has measured itself. */
const FIRST_WIDTH = 720;

/** The width an element has, kept as it changes. */
const useWidth = () => {
  const [width, setWidth] = useState(FIRST_WIDTH);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (element === null) {
      return;
    }
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [width, measure] as const;
};

/** Where a node leads, in words: "Pay it (yes), Refused". */
const leadsTo = (
  id: string,
  lines: readonly PlacedLine[],
  titles: ReadonlyMap<string, string>
) =>
  lines
    .flatMap(({ from, label, to }) => {
      if (from !== id) {
        return [];
      }
      const title = titles.get(to) ?? to;
      return [label === undefined ? title : `${title} (${label})`];
    })
    .join(", ");

const Lines = ({
  height,
  lines,
  selected,
  width,
}: {
  readonly height: number;
  readonly lines: readonly PlacedLine[];
  readonly selected: string | undefined;
  readonly width: number;
}) => {
  const id = useId();
  return (
    // lint-allow no-inline-svg — the lines between the diagram's nodes, no icon.
    <svg aria-hidden className="absolute inset-0" height={height} width={width}>
      <defs>
        <marker
          id={id}
          markerHeight="8"
          markerUnits="userSpaceOnUse"
          markerWidth="8"
          orient="auto"
          refX="7"
          refY="4"
        >
          <path d="M0 0L8 4L0 8z" fill="context-stroke" />
        </marker>
      </defs>
      {lines.map(({ back, from, label, middle, path, to }) => {
        const isLit = selected === from || selected === to;
        return (
          <g key={JSON.stringify([from, to])}>
            <path
              className={
                isLit ? "stroke-foreground" : "stroke-muted-foreground"
              }
              d={path}
              fill="none"
              markerEnd={`url(#${id})`}
              strokeDasharray={back ? "5 4" : undefined}
              strokeOpacity={isLit ? 1 : 0.55}
              strokeWidth={isLit ? 2 : 1.25}
            />
            {label === undefined ? null : (
              <text
                className="fill-muted-foreground stroke-card text-xs"
                dominantBaseline="middle"
                paintOrder="stroke"
                strokeLinejoin="round"
                strokeWidth={6}
                textAnchor="middle"
                x={middle.x}
                y={middle.y}
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};

const NodeCard = ({
  isSelected,
  leads,
  node,
  onSelect,
}: {
  readonly isSelected: boolean;
  readonly leads: string;
  readonly node: DiagramNode;
  readonly onSelect: () => void;
}) => {
  const { icon: Icon, word } = KINDS[node.kind];
  return (
    <button
      aria-pressed={isSelected}
      className="bg-card text-card-foreground ring-foreground/10 hover:bg-muted focus-visible:ring-ring aria-pressed:ring-foreground flex size-full flex-col gap-0.5 overflow-hidden rounded-xl p-2 text-left ring-1 focus-visible:ring-2 focus-visible:outline-none aria-pressed:ring-2"
      onClick={onSelect}
      type="button"
    >
      <span className="text-muted-foreground flex items-center gap-1 text-xs">
        <Icon aria-hidden className="shrink-0" size={16} />
        {word}
      </span>
      <span className="line-clamp-2 text-sm leading-tight font-medium break-words">
        {node.title}
      </span>
      {node.detail === undefined ? null : (
        <span className="text-muted-foreground w-full truncate text-xs">
          {node.detail}
        </span>
      )}
      {leads === "" ? null : <span className="sr-only">Leads to: {leads}</span>}
    </button>
  );
};

/** The selected node in full, for what its card had no room for. */
const Selected = ({
  canOpen,
  leads,
  node,
  onOpen,
}: {
  readonly canOpen: boolean;
  readonly leads: string;
  readonly node: DiagramNode;
  readonly onOpen: (app: string) => void;
}) => {
  const { app } = node;
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-t pt-3 text-sm">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium break-words">{node.title}</span>
        {node.detail === undefined ? null : (
          <span className="text-muted-foreground break-words">
            {node.detail}
          </span>
        )}
        {leads === "" ? null : (
          <span className="text-muted-foreground break-words">
            Then: {leads}
          </span>
        )}
      </div>
      {canOpen && app !== undefined ? (
        <Button
          onClick={() => {
            onOpen(app);
          }}
          size="sm"
          variant="outline"
        >
          Open app
        </Button>
      ) : null}
    </div>
  );
};

export interface DiagramViewProps {
  readonly diagram: Diagram;
  /** What it shows, for a screen reader. */
  readonly label: string;
  /** The node that starts out selected, such as the step something waits in. */
  readonly initial?: string | undefined;
  /** Whether a node's app can be opened from here. */
  readonly canOpen: (app: string) => boolean;
  readonly onOpen: (app: string) => void;
}

export const DiagramView = ({
  canOpen,
  diagram,
  initial,
  label,
  onOpen,
}: DiagramViewProps) => {
  const [width, measure] = useWidth();
  const [selected, setSelected] = useState(initial);
  const placed = useMemo(() => fit(diagram, width), [diagram, width]);
  const titles = useMemo(
    () => new Map(diagram.nodes.map(({ id, title }) => [id, title])),
    [diagram]
  );
  const chosen = diagram.nodes.find(({ id }) => id === selected);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="w-full overflow-x-auto" ref={measure}>
        <div
          className="relative mx-auto"
          style={{ height: placed.height, width: placed.width }}
        >
          <Lines
            height={placed.height}
            lines={placed.lines}
            selected={selected}
            width={placed.width}
          />
          <ol aria-label={label}>
            {placed.nodes.map(({ node, x, y }) => (
              <li
                className="absolute"
                key={node.id}
                style={{
                  height: placed.nodeHeight,
                  left: x,
                  top: y,
                  width: placed.nodeWidth,
                }}
              >
                <NodeCard
                  isSelected={selected === node.id}
                  leads={leadsTo(node.id, placed.lines, titles)}
                  node={node}
                  onSelect={() => {
                    setSelected(selected === node.id ? undefined : node.id);
                  }}
                />
              </li>
            ))}
          </ol>
        </div>
      </div>
      {chosen === undefined ? null : (
        <Selected
          canOpen={chosen.app !== undefined && canOpen(chosen.app)}
          leads={leadsTo(chosen.id, placed.lines, titles)}
          node={chosen}
          onOpen={onOpen}
        />
      )}
    </div>
  );
};
