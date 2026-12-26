// Whether what stands after a credential's name in a text is the credential, or only says where one comes
// from. `token = os.environ["TOKEN"]` holds no secret, and hiding it would hide the script around it.
// Only a value that is such a reference from its start to its end counts, on a line made of plain
// words. Whatever this cannot tell stays a credential.

/** The longest line this looks at. In a longer one nobody can say what belongs to the value. */
export const MOST_LOOKED_AT = 400;

/** `$TOKEN` or `${TOKEN}` in quotes or not, perhaps after `Bearer`. A shell fills it in. */
const SHELL_VARIABLE =
  /^(?<quote>["']?)(?:(?:Basic|Bearer|bearer|token)\s+)?\$(?:[A-Z_]+|\{[A-Z_]+\})\k<quote>/u;
/** `$(command …)`, up to its bracket. */
const SHELL_COMMAND = /^(?<quote>["']?)\$(?=\()/u;
/** `client.get(…)`, `ask_for(…)`, `getToken(…)`, `os.environ[…]`: one word alone could be a password. */
const CALL =
  /^(?:[A-Za-z_]\w*\.[\w.]*\w|[a-z]+_\w*|[a-z]+[A-Z][A-Za-z]*)(?=[([])/u;
/** `process.env.TOKEN`, `self.token`: a part of what a program always has. */
const PART = /^(?:args|config|process|self|settings|this)(?:\.[A-Za-z_]\w*)+/u;
/** After a name in quotes and a colon, a bare word that is itself called after a credential. */
const VARIABLE =
  /^(?=\w*(?:auth|cred|header|key|passw|secret|token))[a-z_]+(?=\s{0,4}[,)}\]])/iu;
/** What a call or a look-up is asked for next: `.json`, `?.value`. */
const MEMBERS = /^(?:\??\.[A-Za-z_]\w*)*/u;

const CLOSES = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
/** A text in quotes, a bracket, the start of a remark, or a quote that nothing ends. */
const PIECES = /"[^"]*"|'[^']*'|`[^`]*`|[()[\]{}]|#|(?<!:)\/\/|\/\*|["'`]/gu;

/** Where what the bracket at `from` opens has ended, or -1 when that is not plain to see. */
const endOfBrackets = (value: string, from: number) => {
  const open: string[] = [];
  for (const { 0: piece, index } of value.slice(from).matchAll(PIECES)) {
    const closing = CLOSES.get(piece);
    if (closing !== undefined) {
      open.push(closing);
    } else if (piece.length === 1 || piece.startsWith("/")) {
      if (open.pop() !== piece) {
        return -1;
      }
      if (open.length === 0) {
        return from + index + 1;
      }
    }
  }
  return -1;
};

/** Where a call or a look-up ends, with all that is asked of its result: `a.b("c")["d"].e()`. */
const endOfCall = (value: string, from: number) => {
  let end = from;
  while (/^[([]/u.test(value.slice(end))) {
    end = endOfBrackets(value, end);
    if (end === -1) {
      return -1;
    }
    end += MEMBERS.exec(value.slice(end))?.[0].length ?? 0;
  }
  return end;
};

/** In a shell a space ends a value, and so does the quote around the whole of it. */
const ENDS_IN_SHELL = /^["']?(?=$|[\s,;)}\]])/u;
const ENDS = /^\s*(?:$|[,;)}\]]|#|\/\/)/u;

/** What follows the reference at the start of `after`, or nothing when the value goes on or is none. */
const pastReference = (after: string, isKeyQuoted: boolean) => {
  const variable = SHELL_VARIABLE.exec(after);
  const command = SHELL_COMMAND.exec(after);
  if (variable !== null || command !== null) {
    const closed =
      command === null ? 0 : endOfBrackets(after, command[0].length);
    const past =
      variable === null ? after.slice(closed) : after.slice(variable[0].length);
    const quote = command?.groups?.quote ?? "";
    return closed !== -1 && past.startsWith(quote) && ENDS_IN_SHELL.test(past)
      ? past
      : undefined;
  }
  const call = CALL.exec(after);
  const name = PART.exec(after) ?? (isKeyQuoted ? VARIABLE.exec(after) : null);
  const end =
    call === null ? (name?.[0].length ?? -1) : endOfCall(after, call[0].length);
  const past = after.slice(end);
  return end !== -1 && ENDS.test(past) ? past : undefined;
};

/** The value is over, whatever the next line holds. */
const IS_OVER = /^["']?\s*[,;]/u;
const LINE_GOES_ON = /(?:\|\||\?\?|\bor|[?+])\s*$/u;
/** How a line starts that belongs to the one before: `|| "…"`, `.orElse("…")`, `or "…"`, `"…"`. */
const GOES_ON =
  /^(?:[|?:+*%&,("'`]|\/\*|\[(?![\s[])|\.\s*[\w"'`]|(?:and|as|or)\b|else\b(?!\s*(?:[:{]|if\b|$))|if\b(?!\s*\()(?!.*(?::|\{|\bthen)\s*$)|->|<>|\.\.(?!\/))/u;

export interface Given {
  /** The rest of the line, from the value on. */
  readonly after: string;
  readonly isKeyQuoted: boolean;
  /** The next line that says something, without the spaces before it. */
  readonly next: string;
}

/** Whether what a credential's name is given only says where the credential comes from. */
export const isReference = ({ after, isKeyQuoted, next }: Given) => {
  // Which quote such a one ends, or does not, each language says differently.
  const past = /\\["'`]/u.test(after)
    ? undefined
    : pastReference(after, isKeyQuoted);
  return (
    past !== undefined &&
    !/\\\s*$/u.test(past) &&
    (IS_OVER.test(past) || !(LINE_GOES_ON.test(past) || GOES_ON.test(next)))
  );
};

/** So many empty lines and remarks may stand between a value and what goes on with it. */
const MOST_SKIPPED = 50;

/** The first line from `from` on that is neither empty nor a remark. */
export const nextLine = (text: string, from: number) => {
  let start = from;
  for (let skipped = 0; skipped < MOST_SKIPPED; skipped += 1) {
    if (start >= text.length) {
      return "";
    }
    const end = text.indexOf("\n", start);
    const line = text.slice(start, end === -1 ? undefined : end).trimStart();
    if (line !== "" && !/^(?:#|\/\/)/u.test(line)) {
      return line;
    }
    start = end === -1 ? text.length : end + 1;
  }
  // Too far to look: as if it went on.
  return "|";
};

/** The parts of a word as people join them: `Secret` and `String`, `XML` and `Parser`, and a number. */
const PARTS = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/gu;
const LONGEST_WORD = 40;
const LONGEST_PART = 16;
/** So short a word can be anything: `s3`, `aB`, `x`. */
const SHORT = 3;

/** Whether this is written as words are: parts of a few letters each, and at most a short number at the end. */
const isPlain = (word: string) => {
  if (/^\d{1,4}$/u.test(word) || word.length <= SHORT) {
    return true;
  }
  const parts = word.length > LONGEST_WORD ? [] : (word.match(PARTS) ?? []);
  return (
    parts.join("") === word &&
    parts.every((part, place) =>
      /\d/u.test(part)
        ? place === parts.length - 1 && part.length <= 2
        : part.length > 1 && part.length <= LONGEST_PART
    )
  );
};

/** A word that is hardly one: with a digit, or two or three letters such as `aB`. */
const ODD = /\p{N}|^\p{Ll}{1,2}\p{Lu}/u;
/** With more of them on a line they may be one secret in pieces: `4821-9034-7716`, `[41, 114, 187]`. */
const MOST_ODD = 2;

/**
 * A value for when there is none: a literal that is the secret itself. After the name asked for,
 * called a default, handed to `orElse(…)`, or after `||`, `or`, `else` and `? … :`.
 */
const FALLBACKS = [
  /(?:get|getenv|fetch|pop|default|env)\([^()]{0,200},\s*(?:\w{1,40}\s*=\s*)?\w{0,2}["'`]/iu,
  /(?:default|fallback)\w{0,20}["']?\s*[:=]\s*\w{0,2}["'`]/iu,
  /(?:or_?else|or_?default|unwrap_or)\(\s*\w{0,2}["'`]/iu,
  /(?:\|\||\?\?|\bor\b|\belse\b)\s*\w{0,2}["'`]/iu,
  /\s\?\s.{0,200}\s:\s*\w{0,2}["'`]/u,
];

/** Why something on a line may be a secret itself, in quotes or not, in a remark too. */
export type Doubt = "fallback" | "long_line" | "odd_words";

/** Nothing when the line is made of plain words. */
export const doubtIn = (line: string): Doubt | undefined => {
  if (line.length > MOST_LOOKED_AT) {
    return "long_line";
  }
  if (FALLBACKS.some((pattern) => pattern.test(line))) {
    return "fallback";
  }
  const words = line.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every(isPlain) &&
    words.filter((word) => ODD.test(word)).length <= MOST_ODD
    ? undefined
    : "odd_words";
};
