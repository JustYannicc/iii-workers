import type { ReactNode } from "react";

/** The approved mock's status chip: a dot and words, coloured only where the tone says something. */
import type { ChipTone } from "./summary-forecast-status.ts";

const toneClass: Record<ChipTone, string> = {
  ok: "pool-chip-ok",
  warn: "pool-chip-warn",
  unknown: "pool-chip-muted",
};

export const StatusChip = function StatusChip({
  tone,
  children,
}: {
  tone: ChipTone;
  children: ReactNode;
}) {
  return (
    <span className={`pool-status-chip ${toneClass[tone]}`}>
      <span aria-hidden="true" className="pool-chip-dot" />
      {children}
    </span>
  );
};
