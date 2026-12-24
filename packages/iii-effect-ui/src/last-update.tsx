// The line that keeps old data from looking live. While a page shows what it read on an earlier
// visit it says that a fresh answer is on its way, and when none could be had it says how old the
// data is. It says nothing about data of this visit.
import { useAtomValue } from "@effect/atom-react";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";

import { standingOf, visit } from "./remembered.ts";
import type { Standing } from "./remembered.ts";

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;

/** How long ago `at` was, in words, for a moment within the last day or so. */
export const agoText = (at: number, now: number): string => {
  const minutes = Math.floor((now - at) / MINUTE_MS);
  if (minutes < 1) {
    return "less than a minute ago";
  }
  return minutes < HOUR_MINUTES
    ? `${minutes} min ago`
    : `${Math.floor(minutes / HOUR_MINUTES)} h ago`;
};

/**
 * How what a read shows stands in this visit. A control that acts on the data is enabled only while
 * `kind` is `fresh`.
 */
export const useStanding = <A, E>(
  result: AsyncResult.AsyncResult<A, E>
): Standing => standingOf(result, useAtomValue(visit));

/** Over the content's corner and out of its flow, so nothing moves when the fresh answer arrives. */
const CORNER: CSSProperties = {
  height: 0,
  overflow: "visible",
  pointerEvents: "none",
  position: "sticky",
  textAlign: "right",
  top: 0,
  zIndex: 1,
};
const LABEL: CSSProperties = {
  background: "var(--color-paper-2)",
  borderRadius: 6,
  color: "var(--color-muted-foreground)",
  display: "inline-block",
  fontSize: 12,
  lineHeight: "16px",
  margin: 6,
  padding: "2px 8px",
};
const LINE: CSSProperties = {
  color: "var(--color-muted-foreground)",
  fontSize: 12,
  lineHeight: "16px",
  padding: "8px 16px 0",
};
const AGAIN: CSSProperties = {
  background: "none",
  border: 0,
  color: "inherit",
  cursor: "pointer",
  font: "inherit",
  padding: 0,
  textDecoration: "underline",
};

const NotUpdated = ({
  at,
  onRetry,
}: {
  readonly at: number;
  readonly onRetry: () => void;
}) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, MINUTE_MS / 2);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return (
    <output style={{ ...LINE, display: "block" }}>
      Couldn’t update. This is from {agoText(at, now)}.{" "}
      <button onClick={onRetry} style={AGAIN} type="button">
        Try again
      </button>
    </output>
  );
};

/** Put it first inside `PageScroll`, with the read the page shows and what reads it again. */
export const LastUpdate = <A, E>({
  onRetry,
  result,
}: {
  readonly onRetry: () => void;
  readonly result: AsyncResult.AsyncResult<A, E>;
}) => {
  const standing = useStanding(result);
  if (standing.kind === "updating") {
    return (
      <div style={CORNER}>
        <output style={LABEL}>Updating…</output>
      </div>
    );
  }
  return standing.kind === "not_updated" ? (
    <NotUpdated at={standing.at} onRetry={onRetry} />
  ) : null;
};
