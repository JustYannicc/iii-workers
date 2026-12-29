// A personal detail that stays covered until somebody points at it, so it isn't in every
// screenshot. A console that sets `<html data-broadcast>` is on a stream or a shared screen: there
// nothing shows a detail.
import type { useConfirm } from "@iii-dev/console-ui";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CSSProperties, PointerEvent } from "react";

const BROADCAST = "data-broadcast";
const isBroadcasting = () => document.documentElement.hasAttribute(BROADCAST);
const onBroadcast = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: [BROADCAST] });
  return () => {
    observer.disconnect();
  };
};

type Confirm = ReturnType<typeof useConfirm>["confirm"];

/** How long a new text has to be on screen before a yes can be meant for it, in ms. */
const READ = 1000;

/**
 * When the press behind the last click began. A button clicks when it is let go, and a page that
 * hangs hears of a click late. A click without a press, a screen reader's, began when it came.
 */
const watchPresses = () => {
  let pressed: number | undefined;
  let clicked = Number.NEGATIVE_INFINITY;
  const onPress = (event: Event) => {
    if (event instanceof KeyboardEvent && event.repeat) {
      // Held since a click before this one.
      pressed ??= Number.NEGATIVE_INFINITY;
    } else {
      pressed = event.timeStamp;
    }
  };
  const onClick = (event: Event) => {
    clicked = pressed ?? event.timeStamp;
    pressed = undefined;
  };
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("keydown", onPress, true);
  document.addEventListener("click", onClick, true);
  return {
    began: () => clicked,
    stop: () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onPress, true);
      document.removeEventListener("click", onClick, true);
    },
  };
};

/**
 * Whether a yes was meant for the text on screen. The text a question opened with counts as read;
 * one that took its place while it was open does once it had been there to read for a while.
 */
const watchReading = () => {
  const presses = watchPresses();
  let shownAt = Number.NEGATIVE_INFINITY;
  let frame = 0;
  return {
    /** Another text takes the place of the one before. */
    changed: () => {
      shownAt = Number.POSITIVE_INFINITY;
      cancelAnimationFrame(frame);
      // The first frame draws the new text, the second comes after it is on screen.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          shownAt = performance.now();
        });
      });
    },
    /** Whether the press behind the last click began once the text could be read. */
    wasRead: () => presses.began() >= shownAt + READ,
    stop: () => {
      presses.stop();
      cancelAnimationFrame(frame);
    },
  };
};

/**
 * The console's question about something with a personal detail in its name. `words` gives its text
 * and is told whether the console is on a stream or a shared screen: then it names no detail. When
 * that changes while the question is open it is asked anew, since its text is fixed once it shows. A
 * yes that began before the new text was there to read was meant for the one before, so it doesn't
 * count: the question stays.
 */
export const confirmPrivate = async (
  confirm: Confirm,
  words: (live: boolean) => Parameters<Confirm>[0]
): Promise<boolean> => {
  const reading = watchReading();
  const ask = async () => await confirm(words(isBroadcasting()));
  let open = ask();
  // Asking again answers the one that is open with no.
  const askAnew = () => {
    open = ask();
    reading.changed();
  };
  const stop = onBroadcast(askAnew);
  const last = async (): Promise<boolean> => {
    const asked = open;
    const answer = await asked;
    if (asked !== open) {
      return await last();
    }
    if (answer && !reading.wasRead()) {
      askAnew();
      return await last();
    }
    return answer;
  };
  try {
    return await last();
  } finally {
    stop();
    reading.stop();
  }
};

/**
 * Whether the console is on a stream or a shared screen now; the page is drawn anew when that
 * changes. For a page that shows details openly everywhere else.
 */
export const useBroadcasting = (): boolean =>
  useSyncExternalStore(onBroadcast, isBroadcasting, () => false);

/** What a question a page draws itself goes by. */
export interface PrivateQuestion {
  /** The console is on a stream or a shared screen: the question names no detail. */
  readonly live: boolean;
  /**
   * For the click on its yes, asked in the click's own handler: false for one that began before the
   * text that is there now could be read. It was meant for the text before, so it doesn't count.
   */
  readonly wasRead: () => boolean;
}

/**
 * `confirmPrivate` for a dialog a page draws itself: `live` changes while it is open, and its text
 * with it. Used in the part that is drawn only while the question is asked.
 */
export const usePrivateQuestion = (): PrivateQuestion => {
  const live = useBroadcasting();
  const reading = useRef<ReturnType<typeof watchReading>>(undefined);
  const drawn = useRef(live);
  // Before anything can be pressed, and in step with the text the same change draws.
  useLayoutEffect(() => {
    const watched = watchReading();
    reading.current = watched;
    return () => {
      reading.current = undefined;
      watched.stop();
    };
  }, []);
  useLayoutEffect(() => {
    if (drawn.current !== live) {
      drawn.current = live;
      reading.current?.changed();
    }
  }, [live]);
  return useMemo(
    () => ({ live, wasRead: () => reading.current?.wasRead() !== false }),
    [live]
  );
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
/**
 * As wide as most emails, whatever is there: a long one would grow the box under the pointer, and a
 * box as wide as its value would say how long that is. Pointing at one that is longer cuts it off;
 * kept shown it breaks into lines.
 */
const LONG: CSSProperties = { width: "28ch" };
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
  /** `long` for an email: room for most of them, the same for each. */
  readonly room?: "long";
}

/**
 * An email, an account's number: covered until the pointer is on it. A tap, a click or Enter keeps
 * it shown until the next one, for a finger, a keyboard and a screen reader. The detail is only in
 * the page while it shows, so a screenshot, a copied row and the page's text are free of it. Two
 * covered details look the same: a row needs something readable beside it to be told apart, and a
 * question before something is removed or used up has to name what it is about. Styled inline, so
 * it holds on every page.
 */
export const Private = ({ value, what, of, room }: PrivateProps) => {
  const [pointed, setPointed] = useState(false);
  /** The value it was kept shown for: another one starts covered. */
  const [keptFor, setKeptFor] = useState<string | undefined>(undefined);
  const live = useBroadcasting();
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
      style={{ ...BARE, ...BOX, ...(room === "long" && LONG) }}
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
