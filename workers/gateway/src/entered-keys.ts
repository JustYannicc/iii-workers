// Counts the API keys entered at the proxy, from its answer to `GET /v0/management/api-key-usage`:
// `{ provider: { "<address>|<key>": { success, failed, … } } }`. The keys are names in that JSON, so it
// is never read whole: each byte is looked at once and forgotten, and a name is only compared with
// the few that are known here.
import { KEY_PROVIDERS } from "./entered-keys-contract.ts";
import type { EnteredCounts } from "./entered-keys-contract.ts";

/** About a thousand keys. A longer answer is not counted at all. */
const MAX_BYTES = 1024 * 1024;
/** The answer is five deep: provider, entry, its recent requests, one of them. */
const MAX_DEPTH = 8;
/** How deep a provider's name, and a count of an entry, stand. */
const PROVIDER_DEPTH = 1;
const COUNT_DEPTH = 3;
const COUNTS = ["failed", "success"] as const;

const QUOTE = 34;
const BACKSLASH = 92;
const SPACES = new Set([9, 10, 13, 32]);
const ZERO = 48;
/** What a number, `true`, `false` and `null` are written with. */
const isPlain = (byte: number) => /[\w+.-]/u.test(String.fromCodePoint(byte));

type Kind = "array" | "object";
const OPENS = new Map<number, Kind>([
  [91, "array"],
  [123, "object"],
]);
const CLOSES = new Map<number, Kind>([
  [93, "array"],
  [125, "object"],
]);

/** What may come next. The first name or value of an object or array may also be its end. */
type Next =
  | "colon"
  | "comma"
  | "first name"
  | "first value"
  | "name"
  | "nothing"
  | "value";

const none = (): EnteredCounts => ({
  claude: { keys: 0, requests: 0 },
  codex: { keys: 0, requests: 0 },
  gemini: { keys: 0, requests: 0 },
  "gemini-interactions": { keys: 0, requests: 0 },
  meta: { keys: 0, requests: 0 },
  other: { keys: 0, requests: 0 },
  vertex: { keys: 0, requests: 0 },
  xai: { keys: 0, requests: 0 },
});

export const enteredKeysCounter = () => {
  let counts = none();
  let bytes = 0;
  let isBroken = false;
  let next: Next = "value";
  const open: Kind[] = [];
  let inside: "escape" | "nothing" | "plain" | "text" = "nothing";
  /** The known names the one being read can still be, and how much of it was read. */
  let candidates: readonly string[] = [];
  let length = 0;
  let provider: keyof EnteredCounts = "other";
  let count: (typeof COUNTS)[number] | undefined;
  const entry = new Map<(typeof COUNTS)[number], number>();

  const isName = () => next === "name" || next === "first name";
  /** Above the counts there are only objects, and a count is only a number. */
  const mayBe = (kind: Kind | "plain" | "text") => {
    if (next !== "value" && next !== "first value") {
      return false;
    }
    if (open.length < COUNT_DEPTH) {
      return kind === "object";
    }
    return open.length > COUNT_DEPTH || count === undefined || kind === "plain";
  };

  const startText = () => {
    if (isName()) {
      length = 0;
      candidates = [];
      if (open.length === PROVIDER_DEPTH) {
        candidates = KEY_PROVIDERS;
      } else if (open.length === COUNT_DEPTH) {
        candidates = COUNTS;
      }
    } else if (!mayBe("text")) {
      isBroken = true;
    }
    inside = "text";
  };

  const endText = () => {
    inside = "nothing";
    if (!isName()) {
      next = "comma";
      return;
    }
    const known = candidates.find((name) => name.length === length);
    if (open.length === PROVIDER_DEPTH) {
      provider = KEY_PROVIDERS.find((name) => name === known) ?? "other";
    } else if (open.length === COUNT_DEPTH) {
      count = COUNTS.find((name) => name === known);
    }
    next = "colon";
  };

  const text = (byte: number) => {
    if (inside === "escape") {
      inside = "text";
    } else if (byte === QUOTE) {
      endText();
    } else if (byte === BACKSLASH) {
      inside = "escape";
      candidates = [];
    } else {
      const at = length;
      candidates = candidates.filter((name) => name.codePointAt(at) === byte);
      length += 1;
    }
  };

  const plain = (byte: number) => {
    if (!isPlain(byte)) {
      isBroken = true;
    } else if (open.length === COUNT_DEPTH && count !== undefined) {
      const digit = byte - ZERO;
      const sum = (entry.get(count) ?? 0) * 10 + digit;
      isBroken ||= digit < 0 || digit > 9 || !Number.isSafeInteger(sum);
      entry.set(count, sum);
    }
  };

  const start = (kind: Kind) => {
    isBroken ||= !mayBe(kind) || open.length === MAX_DEPTH;
    open.push(kind);
    next = kind === "object" ? "first name" : "first value";
    if (open.length === COUNT_DEPTH) {
      entry.clear();
      count = undefined;
    }
  };

  const end = (kind: Kind) => {
    const isEmpty = next === "first name" || next === "first value";
    isBroken ||= open.at(-1) !== kind || !(isEmpty || next === "comma");
    if (open.length === COUNT_DEPTH) {
      const failed = entry.get("failed");
      const success = entry.get("success");
      if (failed === undefined || success === undefined) {
        isBroken = true;
      } else {
        const { keys, requests } = counts[provider];
        counts = {
          ...counts,
          [provider]: { keys: keys + 1, requests: requests + failed + success },
        };
      }
    }
    open.pop();
    next = open.length === 0 ? "nothing" : "comma";
  };

  const comma = () => {
    isBroken ||= next !== "comma";
    next = open.at(-1) === "object" ? "name" : "value";
  };

  const colon = () => {
    isBroken ||= next !== "colon";
    next = "value";
  };

  /** A byte outside of a text. */
  const between = (byte: number) => {
    const opened = OPENS.get(byte);
    const closed = CLOSES.get(byte);
    if (opened !== undefined) {
      start(opened);
    } else if (closed !== undefined) {
      end(closed);
    } else if (byte === QUOTE) {
      startText();
    } else if (byte === 44) {
      comma();
    } else if (byte === 58) {
      colon();
    } else {
      isBroken ||= !mayBe("plain");
      inside = "plain";
      if (count !== undefined && open.length === COUNT_DEPTH) {
        entry.set(count, 0);
      }
      plain(byte);
    }
  };

  const take = (byte: number) => {
    if (inside === "text" || inside === "escape") {
      text(byte);
      return;
    }
    const isSpace = SPACES.has(byte);
    if (inside === "plain") {
      if (!(isSpace || byte === 44 || CLOSES.has(byte))) {
        plain(byte);
        return;
      }
      inside = "nothing";
      next = "comma";
    }
    if (!isSpace) {
      between(byte);
    }
  };

  return {
    /** The counts, once the whole answer was read and had the shape known here. */
    counts: () => (isBroken || next !== "nothing" ? undefined : counts),
    /** Reads the next piece. False: the rest is of no use. */
    feed: (piece: Uint8Array) => {
      bytes += piece.length;
      isBroken ||= bytes > MAX_BYTES;
      for (const byte of piece) {
        if (isBroken) {
          return false;
        }
        take(byte);
      }
      return !isBroken;
    },
  };
};
