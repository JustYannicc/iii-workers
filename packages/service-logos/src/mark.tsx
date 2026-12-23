// One mark, drawn from the data it is given. Nothing here imports the catalogue, so a page that
// knows its one logo (a worker's settings form) carries that one and not all of them.
import { useCallback, useState } from "react";

import { takesTextColour, vanishes } from "./colour.ts";
import type { Icon } from "./drawing.ts";
import { Paint } from "./paint.tsx";

// Match console-blocks' dark variant even when the console theme differs
// from the OS. Observe only the ancestors of a mark that has two variants.
export const Mark = ({
  logo,
  decorative,
  size,
}: {
  readonly logo: Icon;
  readonly decorative: boolean;
  readonly size: number;
}) => {
  const [isDark, setDark] = useState(false);
  const watch = useCallback((svg: SVGSVGElement | null) => {
    if (svg === null) {
      return;
    }
    const sync = () => {
      setDark(svg.closest('.dark, [data-theme="dark"]') !== null);
    };
    sync();
    const observer = new MutationObserver(sync);
    for (
      let node = svg.parentElement;
      node !== null;
      node = node.parentElement
    ) {
      observer.observe(node, { attributeFilter: ["class", "data-theme"] });
    }
    return () => {
      observer.disconnect();
    };
  }, []);
  const alternate = vanishes(logo.hex, "dark") ? logo.dark : undefined;
  const drawing = isDark && alternate ? alternate : logo;
  const inks = [drawing, ...(drawing.layers ?? [])];
  // Keep a light detail on a coloured field (YouTube's play triangle).
  // Use text colour if the mark as a whole would disappear.
  const tint = !logo.dark && takesTextColour(inks.map(({ hex }) => hex));
  return (
    <svg
      aria-hidden={decorative || undefined}
      height={size}
      overflow={drawing.overflow ?? "visible"}
      preserveAspectRatio="xMidYMid meet"
      ref={alternate ? watch : undefined}
      role={decorative ? undefined : "img"}
      viewBox={drawing.viewBox ?? "0 0 24 24"}
      width={size}
    >
      {decorative ? null : <title>{logo.title}</title>}
      <Paint drawing={drawing} tint={tint} />
    </svg>
  );
};
