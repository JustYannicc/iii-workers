// What else comes of a choice, below the text that says the choice itself.
import type { GoesToo } from "../removal.ts";
import { Covered } from "./covered.tsx";

export const GoesTooLine = ({ asking, says }: GoesToo) => (
  // Always there and a box of its own, so what comes into it is announced. While it waits only a
  // screen reader is told so; the button just rests.
  <div
    className={says === undefined ? "sr-only" : undefined}
    aria-live="polite"
  >
    {asking && "Checking what else goes with it."}
    {says !== undefined && (
      <p className="text-pretty">
        <Covered text={says} />
      </p>
    )}
  </div>
);
