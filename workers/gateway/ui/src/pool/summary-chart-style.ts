import { useLayoutEffect, useRef, useState } from "react";

import { labColor } from "./lab.tsx";
import type { PoolUsageSummaryResult } from "./pool-types.ts";
import type { Breakdown } from "./summary-model.ts";

/** The chart's own width, so axis text is drawn at its real size instead of being stretched. */
export const useChartWidth = function useChartWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setWidth(Math.round(entry.contentRect.width));
      }
    });
    if (element !== null) {
      observer.observe(element);
      setWidth(Math.round(element.getBoundingClientRect().width));
    }
    return () => {
      observer.disconnect();
    };
  }, []);
  return [ref, width] as const;
};
/** A model takes its lab's ink, lighter for each further model of the same lab. */
export const chartInks = function chartInks(
  summary: PoolUsageSummaryResult,
  by: Breakdown,
  keys: readonly (string | null)[]
) {
  if (by === "provider") {
    return keys.map((key) => labColor(key));
  }
  const groups = summary.models?.groups ?? summary.daily;
  const seen = new Map<string, number>();
  return keys.map((key) => {
    const provider =
      groups.find((group) => group.model === key)?.provider ?? null;
    const index = seen.get(provider ?? "") ?? 0;
    seen.set(provider ?? "", index + 1);
    return `color-mix(in srgb, ${labColor(provider)} ${Math.max(35, 100 - index * 22)}%, var(--pool-bg))`;
  });
};
