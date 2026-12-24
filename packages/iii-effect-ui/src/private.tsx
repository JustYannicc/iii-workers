// A personal detail that stays covered until somebody points at it, so it isn't in every
// screenshot. A console that sets `<html data-broadcast>` is on a stream or a shared screen: there
// nothing shows a detail.
import { useState, useSyncExternalStore } from "react";
import type { CSSProperties, PointerEvent } from "react";

const BROADCAST = "data-broadcast";
const broadcasting = () => document.documentElement.hasAttribute(BROADCAST);
const onBroadcast = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: [BROADCAST] });
  return () => {
    observer.disconnect();
  };
};

/** The same under every cover: it gives away neither the length nor the shape of what is there. */
const COVER = "covered detail";

// One grid cell for the cover and the detail: showing a short one never makes the box narrower,
// or it would slip from under the pointer and flicker.
const BOX: CSSProperties = {
  display: "inline-grid",
  maxWidth: "100%",
  minWidth: 0,
  textAlign: "left",
  verticalAlign: "bottom",
};
const BARE: CSSProperties = {
  background: "none",
  border: 0,
  borderRadius: 2,
  color: "inherit",
  cursor: "pointer",
  font: "inherit",
  letterSpacing: "inherit",
  margin: 0,
  minHeight: 0,
  // Inside the box: a parent that cuts its text off would cut the focus ring.
  outlineOffset: -2,
  padding: 0,
};
const LINE: CSSProperties = {
  gridArea: "1 / 1",
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
/** Not selected, so it never comes along when somebody copies the row. */
const COVERED: CSSProperties = {
  ...LINE,
  filter: "blur(4px)",
  userSelect: "none",
  WebkitUserSelect: "none",
};
/** Selected and copied like any text; the console's own rule takes that from every button. */
const SHOWN: CSSProperties = {
  ...LINE,
  userSelect: "text",
  WebkitUserSelect: "text",
};
/** All of it: a finger gets no tooltip for what is cut off. */
const KEPT: CSSProperties = {
  ...SHOWN,
  overflow: "visible",
  overflowWrap: "anywhere",
  whiteSpace: "normal",
};

export interface PrivateProps {
  /** What it is, as a screen reader says it: "email", "account number". */
  readonly what: string;
  readonly value: string;
  /** Whose it is, for a screen reader: every cover on a page is called the same without it. */
  readonly of?: string;
}

/**
 * An email, an account's number: covered until the pointer is on it. A tap, a click or Enter keeps
 * it shown until the next one, for a finger, a keyboard and a screen reader. The detail is only in
 * the page while it shows, so a screenshot, a copied row and the page's text are free of it. Two
 * covered details look the same: a row needs something readable beside it to be told apart, and a
 * question before something is removed or used up has to name what it is about. Styled inline, so
 * it holds on every page.
 */
export const Private = ({ value, what, of }: PrivateProps) => {
  const [pointed, setPointed] = useState(false);
  /** The value it was kept shown for: another one starts covered. */
  const [keptFor, setKeptFor] = useState<string | undefined>(undefined);
  const live = useSyncExternalStore(onBroadcast, broadcasting, () => false);
  if (keptFor !== undefined && (live || keptFor !== value)) {
    setKeptFor(undefined);
  }
  const kept = !live && keptFor === value;
  const shown = !live && (pointed || kept);
  const named = of === undefined ? what : `${what} of ${of}`;
  const name = shown ? `${value} (${named})` : `Show ${named}`;
  return (
    <button
      aria-disabled={live || undefined}
      aria-label={live ? `${named} hidden in broadcast mode` : name}
      data-private={shown ? "shown" : "hidden"}
      onClick={() => {
        setKeptFor(kept || live ? undefined : value);
      }}
      onPointerEnter={(event: PointerEvent) => {
        // A finger has no pointer to rest on it: its tap is the click.
        setPointed(event.pointerType !== "touch");
      }}
      onPointerLeave={() => {
        setPointed(false);
      }}
      style={{ ...BARE, ...BOX }}
      type="button"
    >
      <span
        aria-hidden
        style={shown ? { ...COVERED, visibility: "hidden" } : COVERED}
      >
        {COVER}
      </span>
      {shown && <span style={kept ? KEPT : SHOWN}>{value}</span>}
    </button>
  );
};
